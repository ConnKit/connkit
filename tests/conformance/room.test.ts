import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { WebSocket } from "ws";
import { MemoryStore, Relay } from "@connkit/core";
import { FakeClock, sequentialIds } from "@connkit/core/testing";
import type { ServerFrame } from "@connkit/protocol";
import { startServer } from "../../apps/local/src/server.ts";

type Entry = { enter: "create" } | { enter: "join"; code: string; key?: string } | { enter: "resume"; session: string; credential: string }
  | { enter: "adopt"; code: string; credential: string; claim: string };
type Step = {
  name: string; at: number; actor: string; send?: object; drop?: true; expect: Record<string, ServerFrame[]>; closes?: Record<string, number>;
  enter?: Entry["enter"]; session?: string; credential?: string; claim?: string; key?: string; refused?: string;
};
const load = (name: string): Step[] =>
  JSON.parse(readFileSync(new URL(import.meta.resolve(`@connkit/protocol/fixtures/${name}.json`)), "utf8")).steps;

type Peer = { say(text: string): void; drop(): void; frames: ServerFrame[]; closed: number | undefined };
type Allocated = { code?: string; refused?: string };
type Target = { allocate(entry: Entry): Promise<Allocated>; dial(): Promise<Peer>; settle(peers: Peer[]): Promise<void> };

async function runFixture(steps: Step[], target: Target, clock: FakeClock): Promise<void> {
  const peers = new Map<string, Peer>();
  let code = "";
  for (const step of steps) {
    clock.advanceTo(step.at);
    if (step.enter) {
      const allocated = await target.allocate(step.enter === "create" ? { enter: "create" } : step.enter === "join"
        ? { enter: "join", code, ...(step.key === undefined ? {} : { key: step.key }) } : step.enter === "adopt"
        ? { enter: "adopt", code, credential: step.credential!, claim: step.claim! } : { enter: "resume", session: step.session ?? "s1", credential: step.credential! });
      assert.equal(allocated.refused, step.refused, step.name);
      code ||= allocated.code ?? "";
      if (!step.refused) peers.set(step.actor, await target.dial());
    }
    const actor = peers.get(step.actor);
    if (step.send) actor!.say(JSON.stringify(step.send));
    if (step.drop) {
      actor!.drop();
      peers.delete(step.actor);
    }
    await target.settle([...(actor ? [actor] : []), ...peers.values()]);
    for (const [actor, peer] of peers) {
      assert.deepEqual(peer.frames.splice(0), step.expect[actor] ?? [], `${step.name}: ${actor}`);
      if (step.closes?.[actor] !== undefined) {
        assert.equal(peer.closed, step.closes[actor], `${step.name}: ${actor} close code`);
        peers.delete(actor);
      } else {
        assert.equal(peer.closed, undefined, `${step.name}: ${actor} stays open`);
      }
    }
  }
  assert.equal(peers.size, 0);
}

for (const name of ["room", "recovery", "adoption", "collections", "joins"]) {
  test(`${name} fixture against the core, without a transport`, async () => {
    const clock = new FakeClock();
    const relay = new Relay({ clock, ids: sequentialIds(), store: new MemoryStore() });
    await runFixture(load(name), {
      async allocate(entry) {
        const result = entry.enter === "create" ? relay.create("quiz") : entry.enter === "join" ? relay.join("quiz", entry.code, entry.key)
          : entry.enter === "adopt" ? relay.adopt("quiz", entry.code, entry.credential, entry.claim) : relay.resume(entry.session, entry.credential);
        return result.ok ? { code: result.code } : { refused: result.code };
      },
      async dial() {
        const frames: ServerFrame[] = [];
        const peer: Peer = { frames, closed: undefined, say: (text) => socket.receive(text), drop: () => socket.closed() };
        const socket = relay.connect({
          send: (text) => frames.push(JSON.parse(text)) > 0, close: (closeCode) => void (peer.closed ??= closeCode),
          ping: () => {}, abort: () => void (peer.closed ??= 1006),
        })!;
        return peer;
      },
      async settle() {},
    }, clock);
    assert.equal(clock.pending, 0);
  });

  test(`${name} fixture against the local server, over HTTP and WebSocket`, async (t) => {
    const clock = new FakeClock();
    // The clock jumps a minute within one turn, in which no write can finish. That is not a slow client.
    const queues = { ageMs: Infinity };
    const server = await startServer({ port: 0, host: "127.0.0.1", clock, ids: sequentialIds(), queues });
    t.after(() => server.close());
    const origin = `http://127.0.0.1:${server.port}`;
    const raw = new Map<Peer, WebSocket>();
    const post = async (path: string, body: object): Promise<Allocated> => {
      const response = await fetch(origin + path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
      const answer = await response.json() as { code?: string };
      return response.ok ? answer : { refused: answer.code! };
    };
    const bound = () => server.metrics().timing.sockets;
    await runFixture(load(name), {
      allocate: (entry) => entry.enter === "create" ? post("/v1/apps/quiz/rooms", {}) : entry.enter === "join" ? post("/v1/apps/quiz/joins", { code: entry.code, key: entry.key })
        : entry.enter === "adopt" ? post("/v1/apps/quiz/adoptions", { code: entry.code, credential: entry.credential, claim: entry.claim }) : post(`/v1/sessions/${entry.session}/resume`, { credential: entry.credential }),
      async dial() {
        const socket = new WebSocket(`ws://127.0.0.1:${server.port}/v1/relay`, { autoPong: false });
        const peer: Peer = { frames: [], closed: undefined, say: (text) => socket.send(text), drop: () => socket.terminate() };
        socket.on("message", (data) => void peer.frames.push(JSON.parse(data.toString())));
        socket.on("close", (closeCode) => void (peer.closed = closeCode));
        await new Promise((resolve) => socket.once("open", resolve));
        raw.set(peer, socket);
        return peer;
      },
      // A WebSocket pong comes back only after every frame queued before it. The sender goes first, so the
      // relay has handled its frame before anyone else is checked.
      async settle([actor, ...peers]) {
        if (actor && raw.get(actor)!.readyState !== WebSocket.OPEN) {
          const others = peers.filter((peer) => raw.get(peer)!.readyState === WebSocket.OPEN).length;
          while (bound() > others) await sleep(1); // Until the relay has noticed the lost socket.
        }
        for (const peer of actor ? [actor, ...peers] : peers) {
          const socket = raw.get(peer)!;
          if (socket.readyState !== socket.OPEN) continue;
          await new Promise<void>((resolve) => {
            socket.once("pong", () => resolve());
            socket.once("close", () => resolve());
            socket.ping();
          });
        }
        for (const [peer, socket] of raw) while (socket.readyState === socket.CLOSING || (socket.readyState === socket.CLOSED && peer.closed === undefined)) await sleep(1);
      },
    }, clock);
    assert.equal(server.queuedBytes(), 0);
  });
}
