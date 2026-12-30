import { renderSVG } from "uqr";
import type { Box } from "@connkit/sdk";
import { ANSWERS, app, byId, describe } from "./app.ts";

const REFRESH_MS = 2_000;
const DURATION_MS = 60 * 60_000;
const MAX_BYTES = 1_024;

const status = byId("status");
const form = byId<HTMLFormElement>("form");
const ask = byId<HTMLButtonElement>("ask");
const closeButton = byId<HTMLButtonElement>("close");
const endButton = byId<HTMLButtonElement>("end");
const list = byId("answers");

async function main(): Promise<void> {
  const room = (await app.resumeHost()) ?? (await app.host());
  let box: Box | undefined;
  /** Everything up to here is in the list. */
  let after: string | undefined;
  let reading: Promise<void> | undefined;
  /** The question is closed and every answer is in the list. */
  let complete = false;

  const show = () => {
    byId("count").textContent = String([...room.players.values()].filter(({ online }) => online).length);
    form.hidden = box?.closed === false;
    byId("question").hidden = !box;
    if (!room.connected) return void (status.textContent = "Connection lost. Answers are still collected. Reconnecting…");
    if (!box) return void (status.textContent = "Ask the first question");
    byId("asked").textContent = String(box.prompt);
    closeButton.hidden = box.closed;
    status.textContent = `${box.closed ? "Closed" : "Collecting answers"}. ${list.childElementCount} so far`;
  };
  const report = (error: unknown) => void (status.textContent = describe(error));

  const append = (data: unknown) => {
    const item = document.createElement("li");
    // Anyone in the room can send anything, so this is shown as text and reaches other screens only if the host says so.
    const text = typeof data === "string" ? data.slice(0, 200) : "(not text)";
    item.append(text);
    const button = document.createElement("button");
    button.className = "quiet";
    button.textContent = "Show";
    button.onclick = () => void room.setState({ shown: text }).catch(report);
    item.append(button);
    list.append(item);
  };
  /** Only what is new, a page at a time, however many answers there are. */
  const read = async (from: Box) => {
    for await (const page of from.pages(after === undefined ? {} : { after })) {
      if (from !== box) return;
      for (const { data } of page.items) append(data);
      after = page.next;
      show();
    }
  };
  const refresh = () => (reading ??= (async () => {
    if (!box || !room.connected || complete) return;
    const current = box;
    await current.count();
    const { closed } = current; // Before the read, so that one more follows the close.
    await read(current);
    if (current === box) complete = closed;
    show();
  })().finally(() => void (reading = undefined)));

  const url = room.joinUrl("join/");
  byId("code").textContent = room.code;
  byId("link").textContent = url;
  byId("qr").innerHTML = renderSVG(url, { border: 4 }); // Generated markup. The code and URL contain no user input.
  room.onChange(show);
  room.onConnection((connection) => {
    if (connection === "online") refresh().catch(report);
  });

  // After a reload the relay still has every answer, so this page reads them again from the start.
  const last = (await room.collections.list()).at(-1);
  if (last) box = (await room.collections.get(last.id)) as Box;
  await refresh();
  if (room.status === "restoring") await room.ready({ restart: true });
  ask.disabled = endButton.disabled = false;
  show();
  const polling = setInterval(() => void refresh().catch(() => {}), REFRESH_MS);

  form.onsubmit = async (event) => {
    event.preventDefault();
    ask.disabled = true;
    try {
      const prompt = byId<HTMLInputElement>("title").value.trim();
      const next = await room.createCollection({ prompt, durationMs: DURATION_MS, maxBytes: MAX_BYTES, maxPerMember: ANSWERS });
      await room.setState({ shown: null });
      box = next;
      after = undefined;
      complete = false;
      list.replaceChildren();
      show();
    } catch (error) {
      report(error);
    } finally {
      ask.disabled = false;
    }
  };
  closeButton.onclick = async () => {
    try {
      await box?.close();
      await reading;
      await refresh(); // The rest. Nothing can follow it.
    } catch (error) {
      report(error);
    }
  };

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
