import { errorFrame, type ClientFrame, type ErrorCode, type RoomStatus, type ServerFrame } from "@connkit/protocol";

export const HOST = "host";
/** Host transfer and relay failover will change these. Both are fixed while a room has one host and one owner. */
const GENERATION = 1;
const EPOCH = 1;

/** Furthest ahead a host may set a time marker. It closes a window that is already open, so it is never far. */
export const MARK_AHEAD_MS = 60_000;

/** `reserved` has a ticket and has never connected. */
export type Seat = "reserved" | "online" | "disconnected";

/** Immutable. Message routing changes only `seq`, so a step costs nothing in proportion to the room. */
export type RoomState = {
  readonly session: string;
  readonly clockEpoch: string;
  readonly capacity: number;
  readonly status: "pending" | RoomStatus | "ended";
  readonly host: Seat;
  readonly participants: ReadonlyMap<string, Seat>;
  /** Participant IDs are never reused, so a late reply cannot reach a newcomer. */
  readonly joined: number;
  readonly seq: number;
};

export type RoomEvent =
  | { type: "reserve" }
  /** A ticket was redeemed. `resume` is the member's next secret. */
  | { type: "bind"; member: string; resume: string; at: number }
  | { type: "lost"; member: string }
  /** The seat's time to connect or to come back ran out. */
  | { type: "expire"; member: string }
  | { type: "frame"; member: string; frame: RoomFrame; at: number; delay?: Delay }
  /** The clock passed a deadline and everything received before it has been stepped. */
  | { type: "passed"; requestId: string; deadline: number };

/** Frames that concern the room rather than one connection. */
export type RoomFrame = Exclude<ClientFrame, { op: "hello" | "ping" | "timing" }>;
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
  return { session, clockEpoch, capacity, status: "pending", host: "reserved", participants: new Map(), joined: 0, seq: 0 };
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
    case "expire":
      if (event.member === HOST) return state.status === "active" ? { state, effects: [] } : end(state, "EXPIRED");
      // While the host is away nobody loses a seat for being away too. The whole venue may be offline.
      if (state.participants.get(event.member) === "online" || (state.status === "suspended" && state.participants.get(event.member) === "disconnected")) return { state, effects: [] };
      return remove(state, event.member);
    case "frame":
      return receive(state, event);
    case "passed": {
      const { requestId, deadline } = event;
      return { state, effects: [{ type: "send", to: [HOST], frame: { v: 1, op: "marked", requestId, clockEpoch: state.clockEpoch, deadline, epoch: EPOCH, seq: state.seq } }] };
    }
  }
}

function end(state: RoomState, code: ErrorCode): Step {
  return { state: { ...state, status: "ended", participants: new Map() }, effects: [{ type: "end", code }] };
}

function bind(state: RoomState, { member, resume, at }: Extract<RoomEvent, { type: "bind" }>): Step {
  const welcome = { v: 1, op: "welcome", session: state.session, id: member, generation: GENERATION, epoch: EPOCH, clockEpoch: state.clockEpoch, at, resume } as const;
  if (member === HOST) {
    const roster = [...state.participants].flatMap(([id, seat]) => (seat === "reserved" ? [] : [{ member: id, state: seat }]));
    return {
      state: { ...state, status: "active", host: "online" },
      effects: [
        { type: "send", to: [HOST], frame: { ...welcome, status: "active", role: "host", roster } },
        // Also when the room never was suspended: a replaced socket may have swallowed inputs.
        ...toOnline(state, { v: 1, op: "hostStatus", status: "active" }),
      ],
    };
  }
  if (!state.participants.has(member) || state.status === "pending") return { state, effects: [], error: "INVALID_CREDENTIAL" };
  return {
    state: { ...state, participants: new Map(state.participants).set(member, "online") },
    effects: [
      { type: "send", to: [member], frame: { ...welcome, status: state.status as RoomStatus, role: "participant" } },
      { type: "send", to: [HOST], frame: { v: 1, op: "presence", member, state: "online" } },
    ],
  };
}

function lose(state: RoomState, member: string): Step {
  if (member === HOST) {
    if (state.status !== "active") return { state, effects: [] };
    return { state: { ...state, status: "suspended", host: "disconnected" }, effects: toOnline(state, { v: 1, op: "hostStatus", status: "suspended" }) };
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
    state: { ...state, participants },
    // The host never heard of a seat that was reserved but not taken.
    effects: [{ type: "drop", member }, ...(seat === "reserved" ? [] : [{ type: "send", to: [HOST], frame: { v: 1, op: "presence", member, state: "departed" } } as const])],
  };
}

const online = (state: RoomState): string[] => [...state.participants].filter(([, seat]) => seat === "online").map(([id]) => id);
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
      const message = { v: 1, op: "message", from: member, event: frame.event, data: frame.data, epoch: EPOCH, receivedAt: at } as const;
      if (!isHost) {
        if (frame.to !== undefined) return reject("FORBIDDEN");
        if (state.status !== "active") return reject("HOST_AWAY");
        const seq = state.seq + 1;
        const estimatedSentAt = delay ? Math.round((at - delay.ms) * 1000) / 1000 : null;
        return { state: { ...state, seq }, effects: [{ type: "send", to: [HOST], frame: { ...message, seq, estimatedSentAt, uncertaintyMs: delay?.uncertaintyMs ?? null } }] };
      }
      if (frame.to === undefined) return reject("MALFORMED");
      if (frame.to === "all") return { state, effects: [{ type: "send", to: online(state), frame: message }] };
      const target = state.participants.get(frame.to.member);
      if (target !== "online") return reject(target === "disconnected" ? "MEMBER_AWAY" : "NOT_FOUND");
      return { state, effects: [{ type: "send", to: [frame.to.member], frame: message }] };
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
