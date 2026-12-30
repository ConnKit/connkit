import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import type { Page } from "playwright";
import { replay, type Trace } from "../../examples/buzzer/src/round.ts";
import { stage, status } from "./stage.ts";

test("both apps run at once with the same code and never meet", async (t) => {
  const { open, origin, errors, joinBuzzer, server } = await stage(t, { code: () => "SAME22" });
  const buzzer = await open(`${origin}/buzzer/`);
  const voting = await open(`${origin}/voting/`);
  await Promise.all([status(buzzer, "Waiting for players"), status(voting, "Ask the first question")]);
  assert.deepEqual([await buzzer.locator("#code").innerText(), await voting.locator("#code").innerText()], ["SAME22", "SAME22"]);
  assert.equal(server.relay.stats.rooms, 2);

  const ada = await joinBuzzer(origin, "SAME22", "Ada");
  const voters = [];
  for (let i = 0; i < 3; i++) {
    const voter = await open(`${origin}/voting/join/?code=SAME22`, "iPhone 15");
    await voter.getByRole("button", { name: "Join" }).tap();
    await status(voter, "Wait for the question");
    voters.push(voter);
  }
  await voting.getByRole("button", { name: "Ask" }).click();
  await buzzer.getByRole("button", { name: "Open round" }).click();
  const [first, second, third] = voters as [Page, Page, Page];
  await first.getByRole("button", { name: "Music" }).tap();
  await second.getByRole("button", { name: "Science" }).tap();
  await status(second, "Your vote: Science");
  await status(ada, "Buzz!");
  await ada.locator("#buzz").tap();
  await Promise.all([status(buzzer, "Ada buzzed first"), status(voting, "2 votes")]);

  // A reload neither loses the vote nor grants another.
  await second.reload();
  await status(second, "Your vote: Science");
  assert.ok(await second.getByRole("button", { name: "Music" }).isDisabled());
  // Nor does a reload of the host, who is not needed for voting.
  await voting.reload();
  await status(voting, "2 votes");
  await third.getByRole("button", { name: "Science" }).tap();
  await status(voting, "3 votes");
  await voting.getByRole("button", { name: "Close voting" }).click();
  await status(first, "Music: 1, History: 0, Science: 2");
  assert.deepEqual([await buzzer.locator("#count").innerText(), await voting.locator("#count").innerText()], ["1", "3"]);
  assert.deepEqual(errors, []);
});

test("written answers survive a reload of the host, who reads them page by page", async (t) => {
  const { open, origin, errors } = await stage(t);
  const host = await open(`${origin}/suggestions/`);
  await status(host, "Ask the first question");
  const code = await host.locator("#code").innerText();
  const phones = await Promise.all(["Pixel 7", "iPhone 15"].map(async (device) => {
    const page = await open(`${origin}/suggestions/join/?code=${code}`, device);
    await page.getByRole("button", { name: "Join" }).tap();
    await status(page, "Wait for the question");
    return page;
  }));
  await host.getByRole("button", { name: "Ask" }).click();
  const say = async (page: Page, text: string, expected: string) => {
    await page.getByLabel("Your answer").fill(text);
    await page.getByRole("button", { name: "Send" }).tap();
    await status(page, expected);
  };
  await say(phones[0]!, "<img src=x onerror=alert(1)>", "Received: 1. You can send 4 more.");
  await say(phones[1]!, "Chess", "Received: 1.");
  await status(host, "2 so far");
  assert.equal(await host.locator("#answers img").count(), 0); // Shown as text, not markup.

  await host.reload();
  await status(host, "2 so far");
  for (let i = 2; i <= 5; i++) await say(phones[0]!, `Idea ${i}`, `Received: ${i}.`);
  await status(phones[0]!, "Thank you!");
  assert.ok(await phones[0]!.locator("#answer").isHidden());
  await host.getByRole("button", { name: "Stop collecting" }).click();
  await status(host, "Closed. 6 so far");
  await status(phones[1]!, "Wait for the question");
  await host.locator("#answers li", { hasText: "Chess" }).getByRole("button", { name: "Show" }).click();
  await Promise.all(phones.map((page) => page.locator("#shown", { hasText: "Chess" }).waitFor()));
  assert.deepEqual(errors, []);
});

test("phones on unequal networks: measured opening skew, estimated round trip, and a saved round that replays", async (t) => {
  const { hop, origin, errors, hostBuzzer, joinBuzzer } = await stage(t);
  const { host, code } = await hostBuzzer();
  const far = await hop({ up: 40, down: 40 });
  const lopsided = await hop({ up: 10, down: 90 });
  const phones = [
    { name: "Near", added: "none", page: await joinBuzzer(origin, code, "Near"), openings: [] as number[] },
    { name: "Far", added: "40 ms up, 40 ms down", page: await joinBuzzer(far.origin, code, "Far"), openings: [] as number[] },
    { name: "Lopsided", added: "10 ms up, 90 ms down", page: await joinBuzzer(lopsided.origin, code, "Lopsided"), openings: [] as number[] },
  ];
  // All pages share this computer's wall clock, so when each button really unlocks can be compared.
  for (const { page } of phones) await page.evaluate(() => {
    const button = document.getElementById("buzz") as HTMLButtonElement;
    new MutationObserver(() => button.disabled || button.setAttribute("data-opened", String(performance.timeOrigin + performance.now())))
      .observe(button, { attributes: true, attributeFilter: ["disabled"] });
  });
  await host.getByLabel("network delay").check();
  await host.locator("#players li", { hasText: "Lopsided" }).filter({ hasText: "round trip 10" }).waitFor();

  const rounds = 8;
  for (let round = 0; round < rounds; round++) {
    await host.locator("#open").click();
    await Promise.all(phones.map(({ page }) => status(page, "Buzz!")));
    for (const phone of phones) phone.openings.push(Number(await phone.page.locator("#buzz").getAttribute("data-opened")));
    // The far phone presses first. Its press takes longer, so by arrival the near one could win.
    if (round === rounds - 1) {
      const press = (page: Page) => page.evaluate(() => {
        document.getElementById("buzz")!.click();
        return performance.timeOrigin + performance.now();
      });
      const pressed = await press(phones[1]!.page);
      while (performance.timeOrigin + performance.now() < pressed + 25) await new Promise((resolve) => setTimeout(resolve, 1));
      await press(phones[0]!.page);
      await status(host, /buzzed first|Tie/);
    } else {
      await host.getByRole("button", { name: "Cancel round" }).click();
      await status(phones[0]!.page, "Round cancelled");
    }
  }
  const texts = await host.locator("#players li").allInnerTexts();
  for (const { name, added, openings } of phones) {
    const skews = openings.map((at, round) => at - phones[0]!.openings[round]!).sort((a, b) => a - b);
    const rtt = Number(/round trip (\d+)/.exec(texts.find((text) => text.startsWith(name))!)![1]);
    t.diagnostic(`${name} (added ${added}): opened ${skews[rounds / 2]!.toFixed(1)} ms after Near at the median, ${skews[0]!.toFixed(1)} to ${skews.at(-1)!.toFixed(1)}; estimated RTT ${rtt} ms`);
    // Equal delays cancel out. Unequal ones shift the opening by half their difference, and the RTT cannot show it.
    const expected = name === "Lopsided" ? 40 : 0;
    assert.ok(Math.abs(skews[rounds / 2]! - expected) < 15, `${name}: ${skews}`);
  }

  const download = host.waitForEvent("download");
  await host.getByRole("button", { name: "Save rounds" }).click();
  const saved = JSON.parse(await readFile(await (await download).path(), "utf8")) as { trace: Trace; status: string; winners: string[] }[];
  assert.equal(saved.length, rounds);
  for (const { trace, status, winners } of saved) {
    const result = replay(trace);
    assert.deepEqual([result.status, result.winners.map(({ player }) => player)], [status, winners]);
  }
  const { trace, winners } = saved.at(-1)!;
  assert.equal(trace.round.policy, "compensated");
  const order = trace.events.flatMap((event) => (event.type === "press" ? event.player : []));
  assert.deepEqual([order, winners], [["p1", "p2"], ["p2"]]); // Near arrived first. Far had pressed first.
  assert.deepEqual(errors, []);
});
