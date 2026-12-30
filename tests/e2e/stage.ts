import { cp, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { TestContext } from "node:test";
import { chromium, devices, type Page } from "playwright";
import type { Ids } from "@connkit/core";
import { startServer } from "../../apps/local/src/server.ts";
import { systemIds } from "../../apps/local/src/system.ts";
import { proxy } from "./proxy.ts";

const examples = join(import.meta.dirname, "../../examples");

/** Both example apps on one relay, and a browser to open them in. */
export async function stage(t: TestContext, ids: Partial<Ids> = {}) {
  const directory = await mkdtemp(join(tmpdir(), "connkit-e2e-"));
  for (const app of ["buzzer", "voting"]) await cp(join(examples, app, "dist"), join(directory, app), { recursive: true });
  const server = await startServer({ port: 0, host: "127.0.0.1", directory, ids: { ...systemIds, ...ids } });
  const browser = await chromium.launch();
  const errors: string[] = [];
  const closers: (() => unknown)[] = [() => browser.close(), () => server.close(), () => rm(directory, { recursive: true })];
  t.after(async () => {
    for (const close of closers) await close();
  });
  const origin = `http://127.0.0.1:${server.port}`;

  const open = async (url: string, device?: string): Promise<Page> => {
    const page = await (await browser.newContext(device ? devices[device] : {})).newPage();
    page.on("pageerror", (error) => void errors.push(error.message));
    await page.goto(url);
    return page;
  };
  return {
    server, origin, errors, open,
    async hop(delay?: { up: number; down: number }) {
      const hop = await proxy(server.port, delay);
      closers.unshift(() => hop.close());
      return hop;
    },
    async hostBuzzer() {
      const host = await open(`${origin}/buzzer/`);
      await status(host, "Waiting for players");
      return { host, code: await host.locator("#code").innerText() };
    },
    async joinBuzzer(from: string, code: string, name: string) {
      const page = await open(`${from}/buzzer/join/?code=${code}`, "Pixel 7");
      await page.getByLabel("Your name").fill(name);
      await page.getByRole("button", { name: "Join" }).tap();
      await status(page, /Get ready|Buzz!/);
      return page;
    },
  };
}

export const status = (page: Page, text: string | RegExp, timeout = 20_000) => page.locator("#status", { hasText: text }).waitFor({ timeout });
export const players = (host: Page) => host.locator("#players li").allInnerTexts();
