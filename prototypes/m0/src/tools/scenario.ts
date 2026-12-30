import assert from "node:assert/strict";
import { mkdir, writeFile } from "node:fs/promises";
import { networkInterfaces } from "node:os";
import { chromium, type Browser, type Page } from "playwright";
import { decode } from "../client/colyseus-codec.ts";
import { environment } from "./environment.ts";
import { m0 } from "./paths.ts";
import { enter, type Adapter } from "./plain.ts";
import { serve } from "./process.ts";
import { wifiProxy } from "./proxy.ts";

// A private address, not localhost: browsers treat localhost as secure and would hide LAN limits.
const LAN = "10.77.0.1";
const addresses = Object.values(networkInterfaces()).flat().map((entry) => entry!.address);
assert.ok(addresses.every((address) => ["127.0.0.1", "::1", LAN].includes(address)), "run through offline.sh");
await assert.rejects(fetch("http://1.1.1.1", { signal: AbortSignal.timeout(2_000) }), "namespace must have no route out");

type Row = { ms: number; actor: string; direction: string; raw?: string; base64?: string; decoded?: unknown };

const readable = (raw: string | Buffer) =>
  typeof raw === "string" ? { raw } : { base64: raw.toString("base64"), decoded: decode(raw) };

async function run(adapter: Adapter) {
  const relay = await serve(adapter, ["--host", LAN, "--static", m0("dist", adapter)]);
  const wifi = await wifiProxy(relay.port, LAN);
  const trace: Row[] = [];
  const foreign: string[] = [];
  const pageErrors: string[] = [];
  const started = performance.now();
  const record = (actor: string, direction: string, raw: string | Buffer) =>
    void trace.push({ ms: Math.round((performance.now() - started) * 10) / 10, actor, direction, ...readable(raw) });

  const browsers: Browser[] = [];
  const openPage = async (actor: string, url: string): Promise<Page> => {
    const browser = await chromium.launch();
    browsers.push(browser);
    const page = await browser.newPage();
    page.on("request", (request) => void (new URL(request.url()).hostname === LAN || foreign.push(request.url())));
    page.on("pageerror", (error) => void pageErrors.push(`${actor}: ${error.message}`));
    page.on("websocket", (socket) => {
      record(actor, "open", new URL(socket.url()).pathname);
      socket.on("framesent", ({ payload }) => record(actor, "sent", payload));
      socket.on("framereceived", ({ payload }) => record(actor, "received", payload));
      socket.on("close", () => record(actor, "close", ""));
    });
    await page.goto(url);
    return page;
  };
  const events = (page: Page, event: string) =>
    page.locator(`#log [data-event=${event}]`).allTextContents().then((all) => all.map((text) => JSON.parse(text)));
  const expectEvent = (page: Page, event: string, count: number) =>
    page.locator(`#log [data-event=${event}]`).nth(count - 1).waitFor({ state: "attached", timeout: 10_000 });

  try {
    const host = await openPage("host", `${relay.origin}/host.html`);
    await host.locator("#open:enabled").waitFor();
    const code = await host.locator("#code").innerText();
    const join = async (actor: string, port: number) => {
      const page = await openPage(actor, `http://${LAN}:${port}/player.html`);
      await page.locator("input").fill(code.toLowerCase());
      await page.getByRole("button", { name: "Join" }).click();
      await page.locator("#link", { hasText: "online" }).waitFor();
      return page;
    };
    const phone = await join("phone", wifi.port);
    const tablet = await join("tablet", relay.port);
    const plain = await enter(adapter, relay.origin, code, (direction, raw) => record("plain", direction, raw));
    const id = (page: Page) => page.locator("#id").innerText();
    const phoneId = await id(phone);

    // Round 1: everyone presses. The host decides from relay order and answers the winner privately.
    await host.locator("#open").click();
    await Promise.all([expectEvent(phone, "open", 1), expectEvent(tablet, "open", 1)]);
    await plain.client.until(() => plain.client.frames.find((frame) => frame.event === "open"));
    await Promise.all([
      phone.locator("#buzz").click(), tablet.locator("#buzz").click(),
      plain.client.send({ v: 1, op: "send", event: "buzz", data: { round: 1, id: "plain-1" } }),
    ]);
    await expectEvent(host, "input", 3);
    await Promise.all([expectEvent(phone, "result", 1), expectEvent(tablet, "result", 1)]);
    const inputs = await events(host, "input");
    assert.deepEqual(inputs.map((input) => input.seq), [1, 2, 3]);
    assert.ok(inputs.every((input, i) => i === 0 || input.receivedAt >= inputs[i - 1].receivedAt));
    const [{ winner }] = await events(host, "result");
    assert.equal(winner, inputs[0].from);
    const accepted = {
      [phoneId]: (await events(phone, "accepted")).length,
      [await id(tablet)]: (await events(tablet, "accepted")).length,
      [plain.welcome.id as string]: (await plain.client.drain()).filter((frame) => frame.event === "accepted").length,
    };
    assert.deepEqual(accepted, { p1: 0, p2: 0, p3: 0, [winner]: 1 });

    // Round 2 opens, then the phone silently loses its network and presses.
    await host.locator("#open").click();
    await expectEvent(phone, "open", 2);
    const cutAt = performance.now();
    wifi.cut();
    await phone.locator("#link", { hasText: "reconnecting" }).waitFor();
    const detectedMs = performance.now() - cutAt;
    await phone.locator("#buzz").click();
    assert.equal((await events(phone, "press")).at(-1).status, "DISCONNECTED");
    await tablet.locator("#buzz").click();
    await expectEvent(host, "result", 2);
    assert.equal((await events(host, "result"))[1].winner, await id(tablet));

    const restoredAt = performance.now();
    wifi.restore();
    await phone.locator("#link", { hasText: "online" }).waitFor({ timeout: 20_000 });
    const resumedMs = performance.now() - restoredAt;
    assert.equal(await id(phone), phoneId);

    // Round 3: the resumed identity plays on, and the press made offline never surfaces.
    await host.locator("#open").click();
    await expectEvent(phone, "open", 3);
    await phone.locator("#buzz").click();
    await expectEvent(host, "result", 3);
    assert.equal((await events(host, "result"))[2].winner, phoneId);
    await expectEvent(phone, "result", 2); // Missed round 2, so this is its second result.
    const late = (await events(host, "input")).slice(3);
    assert.deepEqual(late.map((input) => [input.from, input.round]), [[await id(tablet), 2], [phoneId, 3]]);

    const lan = await phone.evaluate(() => ({
      isSecureContext, randomUUID: typeof crypto.randomUUID, getRandomValues: typeof crypto.getRandomValues,
    }));
    assert.deepEqual(foreign, []);
    assert.deepEqual(pageErrors, []);
    plain.client.terminate();
    return {
      passed: true, browser: `Chromium ${browsers[0]!.version()}`, round1Inputs: inputs, winner, privateReplies: accepted,
      wifi: { detectedMs: Math.round(detectedMs), resumedMs: Math.round(resumedMs), sameIdentity: true, replayedPresses: 0 },
      lan, foreignRequests: foreign.length, trace,
    };
  } finally {
    await Promise.all(browsers.map((browser) => browser.close()));
    wifi.close();
    await relay.stop();
  }
}

await mkdir(m0("results/traces"), { recursive: true });
const summary: Record<string, unknown> = { environment: environment() };
for (const adapter of ["ws", "colyseus"] as const) {
  const { trace, ...result } = await run(adapter);
  summary[adapter] = result;
  await writeFile(m0(`results/traces/${adapter}.jsonl`), trace.map((row) => JSON.stringify(row)).join("\n") + "\n");
  console.log(adapter, JSON.stringify(result.wifi), JSON.stringify(result.lan));
}
await writeFile(m0("results/scenario.json"), JSON.stringify(summary, null, 2) + "\n");
