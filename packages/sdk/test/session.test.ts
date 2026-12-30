import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { createClient, type ConnKitError } from "../src/index.ts";

/** A relay whose frames and close events happen exactly when told, several in one task if need be. */
class FakeSocket {
  static OPEN = 1;
  static last: FakeSocket;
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
    this.sent.push(JSON.parse(text));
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
  op: "welcome", session, id: role === "host" ? "host" : "p1", role, generation: 1, epoch: 1, clockEpoch: "c", status: "active",
  ...(role === "host" ? { roster: [] } : {}),
});
const online = { op: "presence", member: "p1", state: "online" };
const input = { op: "message", from: "p1", event: "x", data: 1, epoch: 1, receivedAt: 1, seq: 1 };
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
  socket.drop();
  const player = await entering;
  const seen: unknown[] = [];
  player.on("x", (data: unknown) => seen.push(data));
  player.onClose((error: ConnKitError) => seen.push(error.code));
  await tick();
  assert.deepEqual(seen, [1, "DISCONNECTED"]);
});

test("the reason for a disconnect survives a missing close reason", async (t) => {
  for (const [frames, expected] of [
    [[{ op: "error", code: "KICKED", retryable: false }], "KICKED"], [[], "DISCONNECTED"],
  ] as const) {
    const { entering, socket } = await dial(t, "participant");
    socket.deliver(welcome("participant"));
    const player = await entering;
    await tick();
    const codes: string[] = [];
    player.onClose((error: ConnKitError) => codes.push(error.code));
    socket.deliver(...frames);
    socket.drop();
    assert.deepEqual(codes, [expected]);
    t.mock.restoreAll();
  }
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
  for (const [role, frame] of [["host", unnumbered], ["participant", online], ["participant", input]] as const) {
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
