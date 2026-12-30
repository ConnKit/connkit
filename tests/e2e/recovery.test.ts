import assert from "node:assert/strict";
import { test } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { players, stage, status } from "./stage.ts";

test("a phone survives Wi-Fi loss and changing networks as the same player", async (t) => {
  const { hop, errors, hostBuzzer, joinBuzzer, server } = await stage(t);
  const wifi = await hop();
  const { host, code } = await hostBuzzer();
  const ada = await joinBuzzer(wifi.origin, code, "Ada");
  await host.getByRole("button", { name: "Open round" }).click();
  await status(ada, "Buzz!");

  // Lost in silence. The press goes nowhere, now or later.
  wifi.cut();
  await ada.locator("#buzz").tap();
  await status(ada, "Reconnecting…");
  assert.ok(await ada.locator("#buzz").isDisabled());
  wifi.restore();
  await status(ada, "Buzz!");
  await status(host, "Round 1 is open"); // The old press did not arrive.
  await ada.locator("#buzz").tap();
  await status(host, "Ada buzzed first");

  // From one network to the next, faster than reconnecting takes.
  for (let i = 0; i < 6; i++) {
    if (i % 2) wifi.cut();
    else wifi.sever();
    await sleep(300 * i);
    wifi.restore();
    await sleep(200);
  }
  await host.getByRole("button", { name: "Next round" }).click();
  await status(ada, "Buzz!");

  assert.equal((await players(host)).length, 1);
  assert.match((await players(host))[0]!, /^Ada/);
  assert.ok(server.metrics().resumes >= 3);
  assert.deepEqual(errors, []);
});

test("a host that reloads or drops out pauses the room and voids the open round", async (t) => {
  const { hop, open, origin, errors, joinBuzzer } = await stage(t);
  const wifi = await hop();
  const host = await open(`${wifi.origin}/buzzer/`);
  await status(host, "Waiting for players");
  const code = await host.locator("#code").innerText();
  const ada = await joinBuzzer(origin, code, "Ada");
  await host.getByRole("button", { name: "Open round" }).click();
  await status(ada, "Buzz!");

  wifi.sever();
  await status(ada, "Waiting for the host…");
  assert.ok(await ada.locator("#buzz").isDisabled());
  await status(host, "Connected again");
  await host.getByRole("button", { name: "Next round" }).click();
  await status(ada, "Buzz!");

  await host.reload();
  await status(host, "Waiting for players");
  assert.equal(await host.locator("#code").innerText(), code);
  await host.locator("#players li", { hasText: "Ada" }).waitFor(); // Introduced herself again.
  await host.getByRole("button", { name: "Open round" }).click();
  await status(ada, "Buzz!");
  await ada.locator("#buzz").tap();
  await status(host, "Ada buzzed first");
  assert.deepEqual(errors, []);
});

test("opening the room in a second tab moves the player there", async (t) => {
  const { origin, errors, hostBuzzer, joinBuzzer } = await stage(t);
  const { host, code } = await hostBuzzer();
  const ada = await joinBuzzer(origin, code, "Ada");
  // A duplicated tab starts with a copy of the first tab's session storage.
  const copy = await ada.evaluate(() => JSON.stringify(sessionStorage));
  const twin = await ada.context().newPage();
  await twin.addInitScript((saved) => {
    for (const [key, value] of Object.entries(JSON.parse(saved))) if (!sessionStorage.getItem(key)) sessionStorage.setItem(key, String(value));
  }, copy);
  await twin.goto(ada.url());
  await status(twin, /Get ready|Connected|Wait/);
  await status(ada, "This room was opened again somewhere else");
  await sleep(1_500); // They must not take the seat from each other in turns.
  await host.getByRole("button", { name: "Open round" }).click();
  await status(twin, "Buzz!");
  assert.equal((await players(host)).length, 1);
  assert.deepEqual(errors, []);
});
