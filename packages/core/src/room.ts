import { errorFrame, type ClientFrame, type ErrorCode, type RoomStatus, type ServerFrame, type Target, type Welcome } from "@connkit/protocol";

export const HOST = "host";
/** Groups one member may be in, which bounds the roster. */
const GROUPS = 16;

/** Furthest ahead a host may set a time marker. It closes a window that is already open, so it is never far. */
export const MARK_AHEAD_MS = 60_000;

/** `reserved` has a ticket and has never connected. */
export type Seat = "reserved" | "online" | "disconnected";

/** Immutable. Message routing changes only `seq`, so a step costs nothing in proportion to the room. */
export type RoomState = {
  readonly session: string;
  readonly clockEpoch: string;
  readonly capacity: number;
  /** Times this room changed relay process, and host device. */
  readonly epoch: number;
  readonly generation: number;
  /** `restoring` has a host that is not ready. `suspended` may have one too, which took too long. */
  readonly status: "pending" | RoomStatus | "ended";
  readonly host: Seat;
  readonly participants: ReadonlyMap<string, Seat>;
  /** Member to groups. Members without any are left out. */
  readonly groups: ReadonlyMap<string, readonly string[]>;
  /** Participant IDs are never reused, so a late reply cannot reach a newcomer. */
  readonly joined: number;
  readonly seq: number;
};

export type RoomEvent =
  | { type: "reserve" }
  /** A ticket was redeemed. `resume` is the member's next secret. `adopts`: this is another host device than before. */
  | { type: "bind"; member: string; resume: string; at: number; adopts?: boolean; extra?: Partial<Welcome> }
  /** The host took too long to get ready. It still may, but another device may take over. */
  | { type: "stalled" }
  | { type: "lost"; member: string }
  /** The seat's time to connect or to come back ran out. */
  | { type: "expire"; member: string }
  | { type: "frame"; member: string; frame: RoomFrame; at: number; delay?: Delay }
  /** The clock passed a deadline and everything received before it has been stepped. */
  | { type: "passed"; requestId: string; deadline: number };

/** Frames that concern the room rather than one connection. */
export type RoomFrame = Extract<ClientFrame, { op: "send" | "leave" | "kick" | "close" | "mark" | "ready" | "group" | "transfer" }>;
/** Estimated time an input spent on the way to the relay. */
export type Delay = { ms: number; uncertaintyMs: number };

export type Effect =
  | { type: "send"; to: readonly string[]; frame: ServerFrame }
  /** Close one member's socket, after an error frame if there is a code. */
  | { type: "drop"; member: string; code?: ErrorCode }
  /** Send a `passed` event once the clock is beyond `deadline`. */
  | { type: "mark"; requestId: string; deadline: number }
  /** Terminal. Drop everyone left and release the room's code. */
  | { type: "end"; code: ErrorCode };

export type Step = { state: RoomState; effects: Effect[]; reserved?: string; error?: ErrorCode };

export function createRoom(session: string, clockEpoch: string, capacity: number): RoomState {
  return {
    session, clockEpoch, capacity, epoch: 1, generation: 1, status: "pending", host: "reserved",
    participants: new Map(), groups: new Map(), joined: 0, seq: 0,
  };
}

/** Pure room transition. Knows nothing of sockets, tickets, timers or application events. */
export function step(state: RoomState, event: RoomEvent): Step {
  if (state.status === "ended") return { state, effects: [], error: "CLOSED" };
  switch (event.type) {
    case "reserve": {
      if (state.status !== "active") return { state, effects: [], error: "HOST_AWAY" };
      if (state.participants.size >= state.capacity) return { state, effects: [], error: "FULL" };
      const reserved = `p${state.joined + 1}`;
      return { state: { ...state, joined: state.joined + 1, participants: new Map(state.participants).set(reserved, "reserved") }, effects: [], reserved };
    }
    case "bind":
      return bind(state, event);
    case "lost":
      return lose(state, event.member);
    case "stalled":
      return { state: state.status === "restoring" ? { ...state, status: "suspended" } : state, effects: [] };
    case "expire": {
      if (event.member === HOST) return state.status === "pending" || state.status === "suspended" ? end(state, "EXPIRED") : { state, effects: [] };
      // While the host is away nobody loses a seat for being away too. The whole venue may be offline.
      const seat = state.participants.get(event.member);
      if (seat === "online" || (state.status !== "active" && seat === "disconnected")) return { state, effects: [] };
      return remove(state, event.member);
    }
    case "frame":
      return receive(state, event);
    case "passed": {
      const { requestId, deadline } = event;
      return { state, effects: [{ type: "send", to: [HOST], frame: { v: 1, op: "marked", requestId, clockEpoch: state.clockEpoch, deadline, epoch: state.epoch, seq: state.seq } }] };
    }
  }
}

function end(state: RoomState, code: ErrorCode): Step {
  return { state: { ...state, status: "ended", participants: new Map() }, effects: [{ type: "end", code }] };
}

function bind(state: RoomState, { member, resume, at, adopts = false, extra }: Extract<RoomEvent, { type: "bind" }>): Step {
  const { session, epoch, clockEpoch } = state;
  const generation = state.generation + (adopts ? 1 : 0);
  const welcome = { v: 1, op: "welcome", session, id: member, generation, epoch, clockEpoch, at, resume, ...extra } as const;
  if (member === HOST) {
    const roster = [...state.participants].flatMap(([id, seat]) => {
      const groups = state.groups.get(id);
      return seat === "reserved" ? [] : [{ member: id, state: seat, ...(groups ? { groups: [...groups] } : {}) }];
    });
    // Only a new room has nothing to restore.
    const status = state.status === "pending" ? "active" : "restoring";
    return {
      state: { ...state, generation, status, host: "online" },
      effects: [
        { type: "send", to: [HOST], frame: { ...welcome, status, role: "host", roster } },
        // The old socket was still trusted. It may have swallowed inputs.
        ...(state.status === "active" ? toOnline(state, { v: 1, op: "hostStatus", status: "suspended" }) : []),
      ],
    };
  }
  if (!state.participants.has(member) || state.status === "pending") return { state, effects: [], error: "INVALID_CREDENTIAL" };
  return {
    state: { ...state, participants: new Map(state.participants).set(member, "online") },
    effects: [
      { type: "send", to: [member], frame: { ...welcome, status: state.status === "active" ? "active" : "suspended", role: "participant" } },
      { type: "send", to: [HOST], frame: { v: 1, op: "presence", member, state: "online" } },
    ],
  };
}

function lose(state: RoomState, member: string): Step {
  if (member === HOST) {
    return {
      state: { ...state, status: "suspended", host: "disconnected" },
      effects: state.status === "active" ? toOnline(state, { v: 1, op: "hostStatus", status: "suspended" }) : [],
    };
  }
  if (state.participants.get(member) !== "online") return { state, effects: [] };
  return {
    state: { ...state, participants: new Map(state.participants).set(member, "disconnected") },
    effects: [{ type: "send", to: [HOST], frame: { v: 1, op: "presence", member, state: "disconnected" } }],
  };
}

function remove(state: RoomState, member: string): Step {
  const seat = state.participants.get(member);
  if (seat === undefined) return { state, effects: [] };
  const participants = new Map(state.participants);
  participants.delete(member);
  return {
    state: { ...state, participants, groups: regroup(state.groups, member, []) },
    // The host never heard of a seat that was reserved but not taken.
    effects: [{ type: "drop", member }, ...(seat === "reserved" ? [] : [{ type: "send", to: [HOST], frame: { v: 1, op: "presence", member, state: "departed" } } as const])],
  };
}

function regroup(all: RoomState["groups"], member: string, groups: readonly string[]): RoomState["groups"] {
  if (!all.has(member) && groups.length === 0) return all;
  const next = new Map(all);
  if (groups.length === 0) next.delete(member);
  else next.set(member, groups);
  return next;
}

const online = (state: RoomState): string[] => [...state.participants].filter(([, seat]) => seat === "online").map(([id]) => id);
/** Whether a target includes this participant right now. */
export const includes = (state: RoomState, target: Target, member: string): boolean =>
  target === "all" || ("member" in target ? target.member === member : state.groups.get(member)?.includes(target.group) === true);
const toOnline = (state: RoomState, frame: ServerFrame): Effect[] => {
  const to = online(state);
  return to.length === 0 ? [] : [{ type: "send", to, frame }];
};

function receive(state: RoomState, { member, frame, at, delay }: Extract<RoomEvent, { type: "frame" }>): Step {
  const isHost = member === HOST;
  const reject = (code: ErrorCode): Step =>
    ({ state, effects: [{ type: "send", to: [member], frame: errorFrame(code, frame.requestId) }] });
  const ack = (requestId: string): Effect => ({ type: "send", to: [member], frame: { v: 1, op: "ack", requestId } });

  switch (frame.op) {
    case "send": {
      // Sender identity comes from the socket binding. The validator has already refused forged fields.
      const message = { v: 1, op: "message", from: member, event: frame.event, data: frame.data, epoch: state.epoch, receivedAt: at } as const;
      if (!isHost) {
        if (frame.to !== undefined) return reject("FORBIDDEN");
        if (state.status !== "active") return reject("HOST_AWAY");
        const seq = state.seq + 1;
        const estimatedSentAt = delay ? Math.round((at - delay.ms) * 1000) / 1000 : null;
        return { state: { ...state, seq }, effects: [{ type: "send", to: [HOST], frame: { ...message, seq, estimatedSentAt, uncertaintyMs: delay?.uncertaintyMs ?? null } }] };
      }
      if (frame.to === undefined) return reject("MALFORMED");
      const { to } = frame;
      if (to === "all") return { state, effects: [{ type: "send", to: online(state), frame: message }] };
      // An empty group is no error. Its members may just have left.
      if ("group" in to) return { state, effects: [{ type: "send", to: online(state).filter((id) => includes(state, to, id)), frame: message }] };
      const target = state.participants.get(to.member);
      if (target !== "online") return reject(target === "disconnected" ? "MEMBER_AWAY" : "NOT_FOUND");
      return { state, effects: [{ type: "send", to: [to.member], frame: message }] };
    }
    case "leave": {
      if (isHost) return reject("FORBIDDEN");
      const left = remove(state, member);
      return { state: left.state, effects: [ack(frame.requestId), ...left.effects] };
    }
    case "kick": {
      if (!isHost) return reject("FORBIDDEN");
      if ((state.participants.get(frame.member) ?? "reserved") === "reserved") return reject("NOT_FOUND");
      const kicked = remove(state, frame.member);
      return { state: kicked.state, effects: [{ type: "drop", member: frame.member, code: "KICKED" }, ...kicked.effects, ack(frame.requestId)] };
    }
    case "group": {
      if (!isHost) return reject("FORBIDDEN");
      if ((state.participants.get(frame.member) ?? "reserved") === "reserved") return reject("NOT_FOUND");
      const others = (state.groups.get(frame.member) ?? []).filter((group) => group !== frame.group);
      if (frame.action === "add" && others.length >= GROUPS) return reject("FULL");
      const groups = regroup(state.groups, frame.member, frame.action === "add" ? [...others, frame.group] : others);
      return { state: { ...state, groups }, effects: [ack(frame.requestId)] };
    }
    case "ready":
      if (!isHost) return reject("FORBIDDEN");
      if (state.status === "active") return { state, effects: [ack(frame.requestId)] };
      return { state: { ...state, status: "active" }, effects: [ack(frame.requestId), ...toOnline(state, { v: 1, op: "hostStatus", status: "active" })] };
    case "transfer":
      // The relay answers with a code. Every input accepted before this has already been sent to the host.
      if (!isHost) return reject("FORBIDDEN");
      return {
        state: { ...state, status: "restoring" },
        effects: state.status === "active" ? toOnline(state, { v: 1, op: "hostStatus", status: "suspended" }) : [],
      };
    case "mark": {
      if (!isHost) return reject("FORBIDDEN");
      if (frame.clockEpoch !== state.clockEpoch) return reject("STALE_CLOCK");
      if (frame.deadline - at > MARK_AHEAD_MS) return reject("MALFORMED");
      return { state, effects: [{ type: "mark", requestId: frame.requestId, deadline: frame.deadline }] };
    }
    case "close": {
      if (!isHost) return reject("FORBIDDEN");
      const closed = end(state, "CLOSED");
      return { state: closed.state, effects: [ack(frame.requestId), { type: "drop", member }, ...closed.effects] };
    }
  }
}
