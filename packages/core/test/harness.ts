import assert from "node:assert/strict";
import { MemoryStore, Relay, type Ids, type Limits, type Result, type Store } from "../src/index.ts";
import { FakeClock, sequentialIds } from "../src/testing.ts";

type Allocated = { sessionId: string; code: string; ticket: string };
export const ok = (result: Result<Allocated>): Allocated => {
  assert.ok(result.ok, JSON.stringify(result));
  return result;
};

/** What a restarted relay process shares with the one before it. */
export type World = { clock: FakeClock; ids: Ids; store: Store };

export function setup(options: { codes?: string[]; limits?: Partial<Limits>; world?: World; report?: (error: unknown) => void } = {}) {
  const world: World = options.world ?? { clock: new FakeClock(), ids: sequentialIds(options.codes), store: new MemoryStore() };
  const { clock } = world;
  const relay = new Relay({ ...world, ...(options.limits ? { limits: options.limits } : {}), ...(options.report ? { report: options.report } : {}) });
  const queue: (() => void)[] = [];
  /** Lets sockets answer pings between timers, as they would in real time. */
  const wait = (ms: number) => {
    const end = clock.now() + ms;
    for (;;) {
      for (const answer of queue.splice(0)) answer();
      if (clock.next === undefined || clock.next > end) break;
      clock.advanceTo(clock.next);
    }
    clock.advanceTo(end);
  };
  const dial = () => {
    const frames: any[] = [];
    let closed: [number, string] | undefined;
    const link = {
      /** Round trip of a transport ping, or undefined for a network that swallows everything. */
      rtt: 0 as number | undefined,
      aborted: false,
    };
    const socket = relay.connect({
      send: (text) => void frames.push(JSON.parse(text)), close: (...args) => void (closed ??= args),
      ping: (id) => void (link.rtt === 0 ? queue.push(() => socket!.pong(id)) : link.rtt !== undefined && clock.after(link.rtt, () => socket!.pong(id))),
      abort: () => void (link.aborted = true),
    });
    return {
      socket: socket!, frames, link, get closed() { return closed; },
      say: (frame: object) => socket!.receive(JSON.stringify({ v: 1, ...frame })),
      /** Frames since the last call. */
      take: () => frames.splice(0),
    };
  };
  const enter = (ticket: string) => {
    const peer = dial();
    peer.say({ op: "hello", ticket });
    return Object.assign(peer, { secret: peer.frames[0]?.resume as string });
  };
  const room = (players = 0, max?: number) => {
    const allocated = ok(relay.create("quiz", { maxPlayers: max }));
    const host = enter(allocated.ticket);
    const joined = Array.from({ length: players }, () => enter(ok(relay.join("quiz", allocated.code)).ticket));
    for (const peer of [host, ...joined]) peer.take();
    return { ...allocated, host, players: joined };
  };
  /** Comes back with the newest secret the old connection was given. */
  const resume = (session: string, peer: { secret: string }) => {
    const result = relay.resume(session, peer.secret);
    return result.ok ? enter(result.ticket) : result.code;
  };
  return { world, clock, relay, dial, enter, room, resume, wait };
}
