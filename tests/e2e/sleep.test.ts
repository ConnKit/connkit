import assert from "node:assert/strict";
import { test } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import type { Page } from "playwright";
import { players, stage, status } from "./stage.ts";

/**
 * Stops all of the page's scripts, as a phone does in a pocket. Chromium's own "frozen" state has no effect on a
 * headless page, so this is a debugger pause. The page gets no event when it goes on, which is the harder case.
 */
async function freeze(page: Page) {
  await page.evaluate(() => {
    const count = document.body.dataset;
    count.ticks = "0";
    setInterval(() => void (count.ticks = String(Number(count.ticks) + 1)), 100);
  });
  const devtools = await page.context().newCDPSession(page);
  await devtools.send("Debugger.enable");
  const paused = new Promise((resolve) => devtools.once("Debugger.paused", resolve));
  await devtools.send("Debugger.pause");
  await paused;
  return async () => {
    await devtools.send("Debugger.resume");
    await devtools.detach();
    const ticks = Number(await page.evaluate(() => document.body.dataset.ticks));
    assert.ok(ticks < 15, `The page kept running: ${ticks}`);
  };
}

test("a phone survives sleep and a discarded tab as the same player", async (t) => {
  const { hop, errors, hostBuzzer, joinBuzzer, server } = await stage(t);
  const wifi = await hop();
  const { host, code } = await hostBuzzer();
  const ada = await joinBuzzer(wifi.origin, code, "Ada");
  // Asleep, with the radio off, for longer than the page would need to notice.
  const wake = await freeze(ada);
  wifi.cut();
  await sleep(8_000);
  wifi.restore();
  await wake();
  await host.getByRole("button", { name: "Open round" }).click();
  await status(ada, "Buzz!");

  // The browser discards the tab and opens it again.
  await ada.reload();
  await status(ada, "Buzz!");
  await ada.locator("#buzz").tap();
  await status(host, "Ada buzzed first");

  assert.equal((await players(host)).length, 1);
  assert.equal(server.metrics().resumes, 2);
  assert.deepEqual(errors, []);
});
