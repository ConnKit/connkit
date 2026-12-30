import { renderSVG } from "uqr";
import type { Poll, PollResults } from "@connkit/sdk";
import { app, byId, describe } from "./app.ts";

/** How often to ask for the counts while people vote. It costs the same for 5 votes and for 5,000. */
const REFRESH_MS = 1_000;
const DURATION_MS = 60 * 60_000;

const status = byId("status");
const form = byId<HTMLFormElement>("form");
const ask = byId<HTMLButtonElement>("ask");
const closeButton = byId<HTMLButtonElement>("close");
const endButton = byId<HTMLButtonElement>("end");

async function main(): Promise<void> {
  const room = (await app.resumeHost()) ?? (await app.host());
  let poll: Poll | undefined;
  let results: PollResults | undefined;

  const show = () => {
    byId("count").textContent = String([...room.players.values()].filter(({ online }) => online).length);
    form.hidden = results?.final === false;
    byId("question").hidden = !results;
    if (!room.connected) return void (status.textContent = "Connection lost. Voting goes on. Reconnecting…");
    if (!poll || !results) return void (status.textContent = "Ask the first question");
    const { counts, total, final } = results;
    byId("asked").textContent = String(poll.prompt);
    byId("results").replaceChildren(...poll.choices.map((choice) => {
      const item = document.createElement("li");
      item.textContent = `${choice}: ${counts[choice]}`;
      item.style.setProperty("--share", `${total ? (counts[choice]! / total) * 100 : 0}%`);
      return item;
    }));
    closeButton.hidden = final;
    status.textContent = `${final ? "Voting is closed" : "Voting is open"}. ${total} ${total === 1 ? "vote" : "votes"}`;
  };
  /** For whatever poll is current by the time the answer comes. */
  const take = async (from: Poll, asked: Promise<PollResults>) => {
    const next = await asked;
    if (from !== poll || results?.final) return;
    results = next;
    show();
    // Everyone gets these, also those who join later.
    if (next.final) await room.setState({ title: String(from.prompt), results: from.choices.map((choice) => [choice, next.counts[choice]!]) });
  };
  const refresh = async () => {
    if (poll && room.connected && !results?.final) await take(poll, poll.results());
  };
  const report = (error: unknown) => void (status.textContent = describe(error));

  const url = room.joinUrl("join/");
  byId("code").textContent = room.code;
  byId("link").textContent = url;
  byId("qr").innerHTML = renderSVG(url, { border: 4 }); // Generated markup. The code and URL contain no user input.

  room.onChange(show);
  room.onConnection((connection) => {
    if (connection === "online") refresh().catch(report);
  });
  room.onCollectionClosed(() => void refresh().catch(report));

  // After a reload the question is still open, and nobody has to vote again. The relay has everything this page needs.
  const last = (await room.collections.list()).at(-1);
  if (last) poll = (await room.collections.get(last.id)) as Poll;
  await refresh();
  if (room.status === "restoring") await room.ready({ restart: true });
  ask.disabled = endButton.disabled = false;
  show();
  const polling = setInterval(() => void refresh().catch(() => {}), REFRESH_MS);

  form.onsubmit = async (event) => {
    event.preventDefault();
    const lines = byId<HTMLTextAreaElement>("choices").value.split("\n").map((line) => line.trim().slice(0, 40)).filter(Boolean);
    const choices = [...new Set(lines)].slice(0, 12);
    if (choices.length < 2) return void (status.textContent = "Enter at least two choices.");
    ask.disabled = true;
    try {
      poll = await room.createPoll({ prompt: byId<HTMLInputElement>("title").value.trim(), choices, durationMs: DURATION_MS });
      results = undefined;
      await refresh();
    } catch (error) {
      report(error);
    } finally {
      ask.disabled = false;
    }
  };
  closeButton.onclick = () => void (poll && take(poll, poll.close()).catch(report));

  const end = (message: string) => {
    clearInterval(polling);
    ask.disabled = closeButton.disabled = endButton.disabled = true;
    status.textContent = `${message} Reload to start a new room.`;
  };
  room.onClose((error) => end(describe(error)));
  endButton.onclick = () => {
    room.close();
    end("The room has ended.");
  };
}

main().catch((error) => void (status.textContent = describe(error)));
