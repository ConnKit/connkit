import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { networkInterfaces } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { chromium, devices, type Page } from "playwright";

const root = join(import.meta.dirname, "../..");
// A non-loopback address when there is one: browsers grant localhost features that a LAN page lacks.
const lan = Object.values(networkInterfaces()).flat().find((entry) => entry?.family === "IPv4" && !entry.internal)?.address ?? "127.0.0.1";

test("two phones scan in and play on pages that need nothing but the relay", async (t) => {
  const cli = spawn(process.execPath, [join(root, "apps/local/dist/cli.js"), "serve", join(root, "examples/buzzer/dist"), "--port", "0", "--lan", "--address", lan]);
  t.after(() => cli.kill());
  const port = await new Promise<string>((resolve, reject) => {
    cli.stdout.on("data", (data) => {
      const found = /localhost:(\d+)/.exec(String(data));
      if (found) resolve(found[1]!);
    });
    cli.once("exit", () => reject(new Error("the CLI exited")));
  });
  const browser = await chromium.launch();
  t.after(() => browser.close());

  const foreign: string[] = [];
  const errors: string[] = [];
  const frames: Record<string, string[]> = {};
  const watch = async (label: string, options = {}): Promise<Page> => {
    const page = await (await browser.newContext(options)).newPage();
    frames[label] = [];
    page.on("request", (request) => {
      const { hostname, protocol } = new URL(request.url());
      if (protocol !== "data:" && hostname !== "localhost" && hostname !== lan) foreign.push(request.url());
    });
    page.on("pageerror", (error) => void errors.push(`${label}: ${error.message}`));
    page.on("console", (message) => void (message.type() === "error" && errors.push(`${label}: ${message.text()}`)));
    page.on("websocket", (socket) => socket.on("framereceived", ({ payload }) => void frames[label]!.push(String(payload))));
    return page;
  };
  const status = (page: Page, text: string | RegExp) => page.locator("#status", { hasText: text }).waitFor();

  const host = await watch("host");
  await host.goto(`http://localhost:${port}/`);
  await status(host, "Waiting for players");
  const link = await host.locator("#link").innerText();
  assert.match(link, new RegExp(`^http://${lan.replaceAll(".", "\\.")}:${port}/join/\\?code=[A-Z2-9]{6}$`));
  assert.equal(await host.locator("#qr svg").count(), 1);

  const enter = async (label: string, name: string, device: string, expected: string) => {
    const page = await watch(label, devices[device]);
    await page.goto(link); // What the QR code opens.
    await page.getByLabel("Your name").fill(name);
    await page.getByRole("button", { name: "Join" }).tap();
    await status(page, expected);
    return page;
  };
  const ada = await enter("ada", "Ada", "iPhone 15", "Get ready");
  const bob = await enter("bob", "<b>Bob</b>", "Pixel 7", "Get ready");
  await host.locator("#players li", { hasText: "<b>Bob</b>" }).waitFor(); // Shown as text, not markup.

  await host.getByRole("button", { name: "Open round" }).click();
  await Promise.all([status(ada, "Buzz!"), status(bob, "Buzz!")]);
  await bob.locator("#buzz").tap();
  await Promise.all([status(bob, "You were first!"), status(ada, "<b>Bob</b> was first"), status(host, "<b>Bob</b> buzzed first")]);
  assert.ok(await ada.locator("#buzz").isDisabled());
  assert.equal(frames.bob!.filter((frame) => frame.includes('"accepted"')).length, 1);
  assert.equal(frames.ada!.filter((frame) => frame.includes('"accepted"')).length, 0);

  // Someone who joins during an open round can play it.
  await host.getByRole("button", { name: "Next round" }).click();
  const cy = await enter("cy", "Cy", "Pixel 7", "Buzz!");
  await cy.locator("#buzz").tap();
  await Promise.all([status(cy, "You were first!"), status(ada, "Cy was first")]);

  await host.getByRole("button", { name: "End room" }).click();
  await status(ada, "This room has ended.");

  assert.deepEqual([foreign, errors], [[], []]);
});
