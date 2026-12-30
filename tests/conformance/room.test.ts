import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { WebSocket } from "ws";
import { Relay } from "@connkit/core";
import { FakeClock, sequentialIds } from "@connkit/core/testing";
import type { ServerFrame } from "@connkit/protocol";
import { startServer } from "../../apps/local/src/server.ts";

type Step = {
  name: string; at: number; actor: string; enter?: "create" | "join"; send: object;
  expect: Record<string, ServerFrame[]>; closes?: Record<string, number>;
};
const steps: Step[] = JSON.parse(readFileSync(new URL(import.meta.resolve("@connkit/protocol/fixtures/room.json")), "utf8")).steps;

type Peer = { say(text: string): void; frames: ServerFrame[]; closed: number | undefined };
type Target = { allocate(enter: "create" | "join", code: string): Promise<{ code: string }>; dial(): Promise<Peer>; settle(peers: Peer[]): Promise<void> };

async function runFixture(target: Target, clock: FakeClock): Promise<void> {
  const peers = new Map<string, Peer>();
  let code = "";
  for (const step of steps) {
    clock.advanceTo(step.at);
    if (step.enter) {
      const allocated = await target.allocate(step.enter, code);
      code ||= allocated.code;
      peers.set(step.actor, await target.dial());
    }
    peers.get(step.actor)!.say(JSON.stringify(step.send));
    await target.settle([peers.get(step.actor)!, ...peers.values()]);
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

test("room fixture against the core, without a transport", async () => {
  const clock = new FakeClock();
  const relay = new Relay({ clock, ids: sequentialIds() });
  await runFixture({
    async allocate(enter, code) {
      const result = enter === "create" ? relay.create("quiz") : relay.join("quiz", code);
      assert.ok(result.ok);
      return result;
    },
    async dial() {
      const frames: ServerFrame[] = [];
      const peer: Peer = { frames, closed: undefined, say: (text) => socket.receive(text) };
      const socket = relay.connect({
        send: (text) => void frames.push(JSON.parse(text)), close: (closeCode) => void (peer.closed ??= closeCode),
      })!;
      return peer;
    },
    async settle() {},
  }, clock);
  assert.equal(clock.pending, 0);
});

test("room fixture against the local server, over HTTP and WebSocket", async () => {
  const clock = new FakeClock();
  const server = await startServer({ port: 0, host: "127.0.0.1", clock, ids: sequentialIds() });
  const origin = `http://127.0.0.1:${server.port}`;
  const raw = new Map<Peer, WebSocket>();
  await runFixture({
    async allocate(enter, code) {
      const response = await fetch(`${origin}/v1/apps/quiz/${enter === "create" ? "rooms" : "joins"}`, {
        method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(enter === "create" ? {} : { code }),
      });
      assert.equal(response.status, 200);
      return response.json() as Promise<{ code: string }>;
    },
    async dial() {
      const socket = new WebSocket(`ws://127.0.0.1:${server.port}/v1/relay`);
      const peer: Peer = { frames: [], closed: undefined, say: (text) => socket.send(text) };
      socket.on("message", (data) => void peer.frames.push(JSON.parse(data.toString())));
      socket.on("close", (closeCode) => void (peer.closed = closeCode));
      await new Promise((resolve) => socket.once("open", resolve));
      raw.set(peer, socket);
      return peer;
    },
    // A WebSocket pong comes back only after every frame queued before it. The sender goes first, so the
    // relay has handled its frame before anyone else is checked.
    async settle(peers) {
      for (const peer of peers) {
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
  await server.close();
});
