import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { createClient, type ConnKitError } from "../src/index.ts";

/** A relay whose frames and close events happen exactly when told, several in one task if need be. */
class FakeSocket {
  static OPEN = 1;
  static last: FakeSocket;
  /** Whether it confirms goodbyes by itself. */
  confirms = true;
  readyState = 1;
  bufferedAmount = 0;
  sent: any[] = [];
  onopen?: () => void;
  onmessage?: (event: { data: string }) => void;
  onclose?: (event: { code: number; reason: string }) => void;
  constructor() {
    FakeSocket.last = this;
  }
  send(text: string) {
    const frame = JSON.parse(text);
    this.sent.push(frame);
    if (this.confirms && (frame.op === "close" || frame.op === "leave")) setImmediate(() => this.onmessage?.({ data: JSON.stringify({ v: 1, op: "ack", requestId: frame.requestId }) }));
  }
  close() {
    this.readyState = 3;
  }
  deliver(...frames: object[]) {
    for (const frame of frames) this.onmessage!({ data: JSON.stringify({ v: 1, ...frame }) });
  }
  drop(reason = "") {
    this.readyState = 3;
    this.onclose!({ code: 1006, reason });
  }
}

const welcome = (role: "host" | "participant", session = "s1") => ({
  op: "welcome", session, id: role === "host" ? "host" : "p1", role, generation: 1, epoch: 1, clockEpoch: "c", status: "active", at: 1_000, resume: "secret",
  ...(role === "host" ? { roster: [], durability: "memory" } : {}),
});
const online = { op: "presence", member: "p1", state: "online" };
const input = { op: "message", from: "p1", event: "x", data: 1, epoch: 1, receivedAt: 1, seq: 1, estimatedSentAt: null, uncertaintyMs: null };
const output = { op: "message", from: "host", event: "x", data: 1, epoch: 1, receivedAt: 1 };
const tick = () => new Promise((resolve) => setTimeout(resolve, 5));

type Loose = { input: Record<string, unknown>; output: Record<string, unknown> };
async function dial(t: TestContext, role: "host" | "participant", validate = {}) {
  t.mock.method(globalThis, "fetch", async () => Response.json({ sessionId: "s1", code: "ABCDEF", ticket: "t", relayUrl: "/r" }));
  const original = globalThis.WebSocket;
  globalThis.WebSocket = FakeSocket as any;
  t.after(() => void (globalThis.WebSocket = original));
  const app = createClient<Loose>({ appId: "a", endpoint: "http://relay.test", validate });
  const entering = role === "host" ? app.host() : app.join("ABCDEF");
  entering.catch(() => {});
  // Or its pings would keep the process alive.
  t.after(() => entering.then((room) => ("close" in room ? room.close() : room.leave()), () => {}));
  await tick();
  return { entering: entering as Promise<any>, socket: FakeSocket.last };
}

test("frames that arrive in the same task as the welcome reach listeners added after await", async (t) => {
  const { entering, socket } = await dial(t, "host");
  socket.deliver(welcome("host"), online, input);
  const room = await entering;
  const seen: unknown[] = [];
  room.onJoin((player: { id: string }) => seen.push(player.id));
  room.on("x", (_: unknown, data: unknown) => seen.push(data));
  assert.deepEqual(seen, []);
  await tick();
  assert.deepEqual(seen, ["p1", 1]);
});

test("closing at once discards everything still undelivered, even after a remote close", async (t) => {
  let validated = 0;
  const { entering, socket } = await dial(t, "host", { input: { x: (data: unknown) => { validated++; return data; } } });
  socket.deliver(welcome("host"), online, input);
  socket.drop("CLOSED");
  const room = await entering;
  let calls = 0;
  room.onJoin(() => calls++);
  room.onClose(() => calls++);
  room.close();
  await tick();
  assert.deepEqual([calls, validated, room.players.size], [0, 0, 0]);
});

test("a remote close right after the welcome is reported once, after the frames before it", async (t) => {
  const { entering, socket } = await dial(t, "participant");
  socket.deliver(welcome("participant"), output);
  socket.drop("CLOSED");
  const player = await entering;
  const seen: unknown[] = [];
  player.on("x", (data: unknown) => seen.push(data));
  player.onClose((error: ConnKitError) => seen.push(error.code));
  await tick();
  assert.deepEqual(seen, [1, "CLOSED"]);
});

test("a terminal reason ends the session even if the close never arrives or gives no reason", async (t) => {
  for (const code of ["KICKED", "CLOSED", "EXPIRED", "REPLACED"]) {
    const { entering, socket } = await dial(t, "participant");
    socket.deliver(welcome("participant"));
    const player = await entering;
    await tick();
    const seen: string[] = [];
    player.onClose((error: ConnKitError) => seen.push(error.code));
    player.onConnection((state: string) => seen.push(state));
    socket.deliver({ op: "error", code, retryable: false });
    assert.deepEqual([seen, player.connected, player.send("x", 1)], [[code], false, "DISCONNECTED"]);
    t.mock.restoreAll();
  }
});

test("a loss without a reason is temporary, and nothing sent meanwhile is kept", async (t) => {
  const { entering, socket } = await dial(t, "participant");
  socket.deliver(welcome("participant"));
  const player = await entering;
  await tick();
  const seen: string[] = [];
  player.onClose((error: ConnKitError) => seen.push(error.code));
  player.onConnection((state: string) => seen.push(state));
  socket.drop();
  assert.deepEqual([seen, player.send("x", "stale")], [["reconnecting"], "DISCONNECTED"]);
  while (FakeSocket.last === socket) await tick();
  const next = FakeSocket.last;
  next.onopen!();
  next.deliver(welcome("participant"));
  assert.deepEqual([seen, player.stats.reconnects], [["reconnecting", "online"], 1]);
  assert.deepEqual(next.sent.map(({ op }) => op), ["hello", "ping"]); // The ping confirms the new secret.
  player.leave();
});

test("no input is queued while the host is away", async (t) => {
  const { entering, socket } = await dial(t, "participant");
  socket.deliver({ ...welcome("participant"), status: "suspended" });
  const player = await entering;
  await tick();
  const seen: boolean[] = [];
  player.onHostChange((online: boolean) => seen.push(online));
  assert.deepEqual([player.hostOnline, player.send("x", 1)], [false, "PAUSED"]);
  socket.deliver({ op: "hostStatus", status: "active" });
  assert.deepEqual([seen, player.send("x", 2)], [[true], "SENT"]);
  assert.deepEqual(socket.sent.filter(({ op }) => op === "send").map(({ data }) => data), [2]);
  player.leave();
});

test("a welcome for another role or session is refused", async (t) => {
  for (const wrong of [welcome("host"), welcome("participant", "s2")]) {
    const { entering, socket } = await dial(t, "participant");
    socket.deliver(wrong);
    await assert.rejects(entering, { code: "INVALID_DATA" });
    t.mock.restoreAll();
  }
});

test("frames that do not fit the role end the connection instead of reaching the app", async (t) => {
  const { seq: _, ...unnumbered } = input;
  for (const [role, frame] of [["host", unnumbered], ["host", { op: "hostStatus", status: "active" }], ["participant", online], ["participant", input]] as const) {
    const { entering, socket } = await dial(t, role);
    socket.deliver(welcome(role));
    const room = await entering;
    await tick();
    const seen: unknown[] = [];
    room.on("x", () => seen.push("event"));
    room.onClose((error: ConnKitError) => seen.push(error.code));
    socket.deliver(frame);
    assert.deepEqual(seen, ["INVALID_DATA"]);
    t.mock.restoreAll();
  }
});

test("a marker resolves only after the application has seen every input before it", async (t) => {
  const { entering, socket } = await dial(t, "host");
  socket.deliver({ ...welcome("host"), roster: [{ member: "p1", state: "online" }] });
  const room = await entering;
  const seen: unknown[] = [];
  room.on("x", (_: unknown, data: unknown) => seen.push(data));
  const marked = room.mark(5).then(({ seq }: { seq: number }) => seen.push(`marked ${seq}`));
  const { requestId } = socket.sent.find(({ op }) => op === "mark");
  socket.deliver(input, { op: "marked", requestId, clockEpoch: "c", deadline: 5, epoch: 1, seq: 1 });
  await marked;
  assert.deepEqual(seen, [1, "marked 1"]);
});

test("the relay's retry hint survives a code this version does not know", async (t) => {
  const { entering, socket } = await dial(t, "participant");
  socket.deliver(welcome("participant"));
  const player = await entering;
  await tick();
  const seen: unknown[] = [];
  player.onError((error: ConnKitError) => seen.push(error.code, error.retryable));
  socket.deliver({ op: "error", code: "NEW_CODE", retryable: false });
  assert.deepEqual(seen, ["INTERNAL", false]);
});

test("public state that fails validation is reported and the last good one stays", async (t) => {
  const { entering, socket } = await dial(t, "participant", { state: (data: any) => { if (typeof data !== "number") throw new Error(); return data; } });
  const state = (revision: number, data: unknown) => ({ op: "state", revision, data });
  socket.deliver({ ...welcome("participant"), state: { revision: 1, data: 5 } });
  const player = await entering;
  assert.equal(player.state, 5); // Already there, without waiting for an event.
  const seen: unknown[] = [];
  player.onState((data: unknown) => seen.push(data));
  player.onError((error: ConnKitError) => seen.push(error.code));
  await tick();
  socket.deliver(state(2, "six"), state(3, 7), state(3, 7));
  assert.deepEqual([seen, player.state], [["INVALID_DATA", 7], 7]);
});

test("a refused request does not end the session, whatever the reason", async (t) => {
  const { entering, socket } = await dial(t, "host");
  socket.deliver(welcome("host"));
  const room = await entering;
  await tick();
  const asked = room.collections.get("gone");
  const { requestId } = socket.sent.at(-1);
  socket.deliver({ op: "error", code: "EXPIRED", message: "", retryable: false, requestId }, { op: "error", code: "EXPIRED", message: "", retryable: false, requestId: "r999" });
  await assert.rejects(asked, { code: "EXPIRED" });
  assert.equal(room.connected, true);
});

/** A host that has ended its room on a connection that says only what it is told to. */
async function ending(t: TestContext, before?: (room: any) => void) {
  const { entering, socket } = await dial(t, "host");
  socket.deliver(welcome("host"));
  const room = await entering;
  await tick();
  before?.(room);
  await tick();
  socket.confirms = false;
  room.close();
  const { requestId } = socket.sent.find(({ op }) => op === "close");
  t.after(() => socket.onmessage?.({ data: JSON.stringify({ v: 1, op: "ack", requestId }) })); // If the test failed, it would go on trying.
  /** Waits for the next connection, which confirms. Returns what was said on it. */
  const again = async () => {
    for (let i = 0; i < 200 && FakeSocket.last === socket; i++) await tick();
    assert.notEqual(FakeSocket.last, socket, "it did not try again");
    const next = FakeSocket.last;
    next.onopen!();
    next.deliver(welcome("host"));
    await tick();
    return next.sent.map(({ op }) => op);
  };
  return { socket, requestId, again };
}

test("the end of a room is not taken as confirmed by a refusal that asks to try again", async (t) => {
  const { socket, requestId, again } = await ending(t);
  socket.deliver({ op: "error", requestId, code: "NOT_SAVED", retryable: true });
  assert.deepEqual(await again(), ["hello", "close"]);
});

test("the end of a room is not taken as confirmed by the late answer to an earlier request", async (t) => {
  const { socket, requestId, again } = await ending(t, (room) => void room.setState(1).catch(() => {}));
  const earlier = socket.sent.find(({ op }) => op === "state").requestId;
  assert.notEqual(earlier, requestId);
  socket.deliver({ op: "ack", requestId: earlier, revision: 1 });
  assert.equal(socket.readyState, 1); // Still waiting.
  socket.drop();
  assert.deepEqual(await again(), ["hello", "close"]);
});

test("once the end of a room is confirmed nothing is repeated", async (t) => {
  const { socket, requestId } = await ending(t);
  socket.deliver({ op: "ack", requestId });
  assert.equal(socket.readyState, 3);
  await new Promise((resolve) => setTimeout(resolve, 400)); // The first repetition comes within 250 ms.
  assert.equal(FakeSocket.last, socket);
});
