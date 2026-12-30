import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import type { Page } from "playwright";
import { createClient } from "@connkit/sdk";
import { stage, status } from "./stage.ts";

type Frames = { sent: any[]; received: any[]; sockets: number };
/** Everything a page exchanges with the relay from now on, and how many sockets it takes. */
function capture(page: Page): Frames {
  const frames: Frames = { sent: [], received: [], sockets: 0 };
  page.on("websocket", (socket) => {
    frames.sockets++;
    socket.on("framesent", ({ payload }) => void frames.sent.push(JSON.parse(String(payload))));
    socket.on("framereceived", ({ payload }) => void frames.received.push(JSON.parse(String(payload))));
  });
  return frames;
}
const hands = ({ received }: Frames) => received.flatMap(({ event, data }) => (event === "hand" && data ? [data as { round: number; cards: number[]; played: number | null }] : []));

async function table(t: TestContext, options = {}) {
  const scene = await stage(t, {}, options);
  const { open, origin, hop } = scene;
  const wifi = await hop(); // Between the first host and the relay.
  const first = await open("about:blank");
  const watched = { first: capture(first) } as Record<string, Frames>;
  await first.goto(`${wifi.origin}/cards/`);
  await first.getByRole("button", { name: "New game" }).click();
  await status(first, "Waiting for players");
  const code = await first.locator("#code").innerText();
  const join = async (name: string) => {
    const page = await open("about:blank", "Pixel 7");
    watched[name] = capture(page);
    await page.goto(`${origin}/cards/join/?code=${code}`);
    await page.getByLabel("Your name").fill(name);
    await page.getByRole("button", { name: "Join" }).tap();
    await first.locator("#players li", { hasText: name }).waitFor();
    return page;
  };
  const [ada, bob] = [await join("Ada"), await join("Bob")];
  await first.getByText("Other devices").click();
  await first.getByRole("button", { name: "New recovery code" }).click();
  const recovery = await first.locator("#credential").innerText();
  await first.getByRole("button", { name: "Deal" }).click();
  await Promise.all([status(ada, "Play a card"), status(bob, "Play a card")]);
  const watcher = await join("Eve");
  await status(watcher, "You are watching");
  const takeOver = async (credential = recovery) => {
    const page = await open("about:blank");
    watched.second = capture(page);
    await page.goto(`${origin}/cards/`);
    await page.getByLabel("Room code").fill(code.toLowerCase());
    await page.getByLabel("Recovery or transfer code").fill(credential.toLowerCase());
    await page.getByRole("button", { name: "Take over" }).click();
    return page;
  };
  const play = (page: Page) => page.locator("#hand button").first().tap();
  /** Everyone plays their cards from trick `from` on. */
  const finish = async (host: Page, from: number) => {
    for (let trick = from; trick <= 5; trick++) {
      for (const page of [ada, bob]) {
        await page.locator("#hand button:enabled").first().waitFor();
        await play(page);
        await page.locator("#status", { hasText: new RegExp(`You played|Play a card|Game over`) }).waitFor();
      }
      await host.locator("#last", { hasText: `trick ${trick}:` }).waitFor();
    }
    await status(host, /with \d/);
    await Promise.all([status(ada, "Game over"), status(bob, "Game over")]);
  };
  return { ...scene, wifi, first, ada, bob, watcher, code, recovery, watched, takeOver, play, finish };
}

/** Nothing that a player's device received may help it to run the room or to see another hand. */
function assertPrivate(watched: Record<string, Frames>, recovery: string) {
  const host = [watched.first!, watched.second].flatMap((frames) => frames?.received ?? []);
  const secrets = [recovery, recovery.replaceAll("-", ""), ...host.flatMap(({ resume, credential }) => [resume, credential].filter(Boolean))];
  assert.ok(secrets.length >= 4);
  for (const name of ["Ada", "Bob", "Eve"]) {
    const { received } = watched[name]!;
    const text = JSON.stringify(received);
    for (const secret of secrets) assert.equal(text.includes(secret), false, name);
    assert.deepEqual([...new Set(received.map(({ op }) => op))].filter((op) => !["welcome", "message", "state", "hostStatus", "pong"].includes(op)), []);
    for (const { state, checkpoint, roster } of received.filter(({ op }) => op === "welcome")) {
      assert.deepEqual([checkpoint, roster], [undefined, undefined]);
      assert.equal(JSON.stringify(state ?? null).includes('"hand"'), false);
    }
  }
  const [ada, bob] = [watched.Ada!, watched.Bob!].map((frames) => new Set(hands(frames).flatMap(({ cards }) => cards)));
  assert.deepEqual([ada!.size, bob!.size, [...ada!].filter((card) => bob!.has(card)), hands(watched.Eve!)], [5, 5, [], []]);
  const cues = (name: string) => watched[name]!.received.filter(({ event }) => event === "turn").length;
  assert.ok(cues("Ada") > 0 && cues("Eve") === 0); // Sent to the table only.
}

test("host A is lost in the middle of a trick, host B finishes it, the phones stay connected and A is turned away", async (t) => {
  const { wifi, first, ada, bob, watched, recovery, errors, takeOver, play, finish } = await table(t);
  await play(ada);
  await status(ada, "You played");
  wifi.sever();
  wifi.cut();
  await Promise.all([status(ada, "paused"), status(bob, "paused")]);
  assert.ok(await bob.locator("#hand button").first().isDisabled());

  const second = await takeOver();
  await status(second, "Trick 1: choose a card");
  await status(ada, "You played"); // Confirmed by A, so B knows it.
  await status(bob, "Play a card");
  await second.locator("#players li", { hasText: "Ada" }).filter({ hasText: "played" }).waitFor();
  await play(bob);
  await second.locator("#last", { hasText: "trick 1:" }).waitFor();

  wifi.restore();
  await first.getByRole("heading", { name: "Another device runs this game now" }).waitFor();
  await finish(second, 2);
  assert.deepEqual(["Ada", "Bob", "Eve"].map((name) => watched[name]!.sockets), [1, 1, 1]);
  assertPrivate(watched, recovery);
  assert.deepEqual(errors, []);
});

test("the relay restarts, everyone returns, and a second host finishes the game", async (t) => {
  const { wifi, first, ada, bob, watched, recovery, errors, takeOver, play, finish, restart } = await table(t, { disk: true });
  await play(ada);
  await status(ada, "You played");
  await restart(async () => {
    wifi.cut();
    await Promise.all([status(ada, "Reconnecting"), status(bob, "Reconnecting")]);
  });
  await Promise.all([status(ada, "paused"), status(bob, "paused")]);
  const second = await takeOver();
  await status(second, "Trick 1: choose a card");
  await status(ada, "You played");
  await play(bob);
  await second.locator("#last", { hasText: "trick 1:" }).waitFor();
  wifi.restore();
  await first.getByRole("heading", { name: "Another device runs this game now" }).waitFor();

  // The same with nobody lost: the page that is there goes on by itself.
  await restart();
  await finish(second, 2);
  assertPrivate(watched, recovery);
  assert.deepEqual(errors, []);
});

test("moving the game on purpose, taking that back, and reloading the host", async (t) => {
  const { first, ada, bob, errors, takeOver } = await table(t);
  await first.getByRole("button", { name: "Move to another device" }).click();
  await status(ada, "paused");
  await first.getByRole("button", { name: "Stay on this device" }).click();
  await status(ada, "Play a card");
  await first.reload();
  await status(first, "Trick 1: choose a card");
  await status(ada, "Play a card");
  await first.getByText("Other devices").click();
  await first.getByRole("button", { name: "Move to another device" }).click();
  const second = await takeOver(await first.locator("#credential").innerText());
  await status(second, "Trick 1: choose a card");
  await first.getByRole("heading", { name: "Another device runs this game now" }).waitFor();
  // Removed from the table: no more cards, and no longer waited for.
  await second.getByRole("button", { name: "Remove Bob" }).click();
  await status(bob, "You are watching");
  await second.getByRole("button", { name: "Remove Ada" }).click();
  await second.getByRole("button", { name: "Deal" }).click();
  await Promise.all([status(ada, "Play a card"), status(bob, "Play a card")]);
  assert.deepEqual(errors, []);
});

test("a saved game of another version says so, and the host can start over with the same players", async (t) => {
  const { open, origin, errors } = await stage(t);
  // Stands for a newer version of the host page.
  const newer = createClient<any>({ appId: "cards", endpoint: origin, checkpoint: { schema: 99 }, store: null });
  const room = await newer.host();
  await room.checkpoint({ tricks: "in a new form" });
  const phone = await open(`${origin}/cards/join/?code=${room.code}`, "Pixel 7");
  await phone.getByLabel("Your name").fill("Ada");
  await phone.getByRole("button", { name: "Join" }).tap();
  await status(phone, "Wait for the cards");
  const credential = await room.transfer();
  const host = await open(`${origin}/cards/`);
  await host.getByLabel("Room code").fill(room.code);
  await host.getByLabel("Recovery or transfer code").fill(credential);
  await host.getByRole("button", { name: "Take over" }).click();
  await host.getByRole("alert").filter({ hasText: "The saved state does not fit this version of the page." }).waitFor();
  await status(host, "Paused");
  await status(phone, "paused");
  await host.getByRole("button", { name: "Start over" }).click();
  await status(host, "Waiting for players");
  await host.getByRole("button", { name: "Deal" }).click();
  await status(phone, "Play a card");
  assert.deepEqual(errors, []);
});
