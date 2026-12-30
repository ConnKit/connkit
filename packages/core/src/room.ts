import { errorFrame, type ClientFrame, type ErrorCode, type ServerFrame } from "@connkit/protocol";

export const HOST = "host";
/** Host transfer and relay failover will change these. Both are fixed while a room has one host and one owner. */
const GENERATION = 1;
const EPOCH = 1;

type Seat = "reserved" | "online";

/** Immutable. Message routing changes only `seq`, so a step costs nothing in proportion to the room. */
export type RoomState = {
  readonly session: string;
  readonly clockEpoch: string;
  readonly capacity: number;
  readonly status: "pending" | "active" | "ended";
  readonly host: Seat;
  readonly participants: ReadonlyMap<string, Seat>;
  /** Participant IDs are never reused, so a late reply cannot reach a newcomer. */
  readonly joined: number;
  readonly seq: number;
};

export type RoomEvent =
  | { type: "reserve" }
  | { type: "bind"; member: string }
  /** The seat's ticket expired unused, or its socket closed. */
  | { type: "gone"; member: string }
  | { type: "frame"; member: string; frame: Exclude<ClientFrame, { op: "hello" | "ping" }>; at: number }
  | { type: "expire" };

export type Effect =
  | { type: "send"; to: readonly string[]; frame: ServerFrame }
  /** Close one member's socket, after an error frame if there is a code. */
  | { type: "drop"; member: string; code?: ErrorCode }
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
      return bind(state, event.member);
    case "gone":
      return event.member === HOST ? end(state, "CLOSED") : remove(state, event.member);
    case "expire":
      return end(state, "EXPIRED");
    case "frame":
      return receive(state, event.member, event.frame, event.at);
  }
}

function end(state: RoomState, code: ErrorCode): Step {
  return { state: { ...state, status: "ended", participants: new Map() }, effects: [{ type: "end", code }] };
}

function bind(state: RoomState, member: string): Step {
  const welcome = { v: 1, op: "welcome", session: state.session, id: member, generation: GENERATION, epoch: EPOCH, clockEpoch: state.clockEpoch, status: "active" } as const;
  if (member === HOST) {
    return {
      state: { ...state, status: "active", host: "online" },
      effects: [{ type: "send", to: [HOST], frame: { ...welcome, role: "host", roster: online(state) } }],
    };
  }
  if (!state.participants.has(member)) return { state, effects: [], error: "INVALID_CREDENTIAL" };
  return {
    state: { ...state, participants: new Map(state.participants).set(member, "online") },
    effects: [
      { type: "send", to: [member], frame: { ...welcome, role: "participant" } },
      { type: "send", to: [HOST], frame: { v: 1, op: "presence", member, state: "online" } },
    ],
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
    effects: seat === "online" ? [{ type: "send", to: [HOST], frame: { v: 1, op: "presence", member, state: "departed" } }] : [],
  };
}

const online = (state: RoomState): string[] => [...state.participants].filter(([, seat]) => seat === "online").map(([id]) => id);

function receive(state: RoomState, member: string, frame: Extract<RoomEvent, { type: "frame" }>["frame"], at: number): Step {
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
        const seq = state.seq + 1;
        return { state: { ...state, seq }, effects: [{ type: "send", to: [HOST], frame: { ...message, seq } }] };
      }
      if (frame.to === undefined) return reject("MALFORMED");
      if (frame.to === "all") return { state, effects: [{ type: "send", to: online(state), frame: message }] };
      if (state.participants.get(frame.to.member) !== "online") return reject("NOT_FOUND");
      return { state, effects: [{ type: "send", to: [frame.to.member], frame: message }] };
    }
    case "leave": {
      if (isHost) return reject("FORBIDDEN");
      const left = remove(state, member);
      return { state: left.state, effects: [ack(frame.requestId), { type: "drop", member }, ...left.effects] };
    }
    case "kick": {
      if (!isHost) return reject("FORBIDDEN");
      if (state.participants.get(frame.member) !== "online") return reject("NOT_FOUND");
      const kicked = remove(state, frame.member);
      return { state: kicked.state, effects: [{ type: "drop", member: frame.member, code: "KICKED" }, ...kicked.effects, ack(frame.requestId)] };
    }
    case "close": {
      if (!isHost) return reject("FORBIDDEN");
      const closed = end(state, "CLOSED");
      return { state: closed.state, effects: [ack(frame.requestId), { type: "drop", member }, ...closed.effects] };
    }
  }
}
