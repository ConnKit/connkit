---
title: Keep screens in sync
description: Show the same announcement on any number of displays, and keep a private queue that survives a reload.
---

You build an announcement board that runs in browsers. A control page holds a queue of announcements, and every display shows the current one. Displays can be switched on at any time and show the right text at once. The control page can be reloaded without losing the queue.

The [remote control](/docs/tutorials/remote-control/) sent events. This tutorial uses the two kinds of state that the relay keeps for a room:

| | Public state | Checkpoint |
| --- | --- | --- |
| Written with | `room.setState` | `room.checkpoint` |
| Who gets it | Every participant, at once and on joining | Only the host, when it asks |
| Largest size | 32 KiB | 256 KiB |
| Here | The announcement on display | That, and the queue |

Start with the project from [Installation](/docs/installation/) and replace its source files and pages with the ones below.

## 1. Describe the state

There are no events this time. The queue must not be in the public state: whatever is there reaches every display, and anyone who can open a display page can read it.

```ts title="src/shared.ts"
import { createClient } from "@connkit/sdk";

interface Board {
  input: object;
  output: object;
  /** Every display has the latest one. */
  state: { shown: string };
  /** Only for the control page. */
  checkpoint: { shown: string; queue: string[] };
}
export type Saved = Board["checkpoint"];

export const app = createClient<Board>({
  appId: "board",
  // Raise this when an older control page could no longer read what this one saves.
  checkpoint: { schema: 1 },
});

export const byId = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;

/** Shows why a page cannot start, and stops it. */
export function stop(error: unknown): never {
  byId("status").textContent = error instanceof Error ? error.message : String(error);
  throw error;
}
```

## 2. Make the display

```html title="public/join/index.html"
<!doctype html>
<html lang="en">
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>Display</title>
  <style>
    body { font: 5vw system-ui; margin: 0; min-height: 100vh; display: grid; place-content: center; text-align: center; background: #222; color: #fff; }
    #status { font-size: 1rem; position: fixed; bottom: 1rem; width: 100%; }
  </style>
  <p id="shown"></p>
  <p id="status" role="status">Connecting…</p>
  <script type="module" src="../join.js"></script>
</html>
```

```ts title="src/join.ts"
import { app, byId, stop } from "./shared";

const code = new URLSearchParams(location.search).get("code") ?? stop("Open the link from the control page.");
const display = await app.resume(code).then((found) => found ?? app.join(code)).catch(stop);

function show() {
  byId("shown").textContent = display.state?.shown || "Welcome";
  byId("status").textContent = display.connected ? "" : "Reconnecting…";
}

show(); // The state that came with joining.
display.onState(show); // Every change after that.
display.onConnection(show);
display.onClose((error) => {
  byId("status").textContent = error.message;
  // Nobody stands next to a display to press a button. A reload joins the room anew, if it still exists.
  setTimeout(() => location.reload(), 5_000);
});
```

Call `show` once yourself. `onState` reports changes, and the state that a display receives while joining is not a change. Without that first call, a display that joins late stays empty until the next announcement.

After a lost connection, the display gets the latest state by itself. If two announcements changed in the meantime, `onState` runs once, with the newest.

## 3. Make the control page

```html title="public/index.html"
<!doctype html>
<html lang="en">
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>Control</title>
  <style>
    body { font: 1.1rem system-ui; max-width: 40rem; margin: 2rem auto; padding: 0 1rem; }
    button, input { font: inherit; padding: 0.4rem 0.8rem; }
  </style>
  <h1>Now: <span id="shown"></span></h1>
  <h2>Queue</h2>
  <ol id="queue"></ol>
  <form id="add"><input id="text" aria-label="Announcement" maxlength="200" required> <button disabled>Add</button></form>
  <p><button id="next" disabled>Show next</button></p>
  <p id="status" role="status">Opening a room…</p>
  <p><a id="link" target="_blank"></a></p>
  <script type="module" src="host.js"></script>
</html>
```

```ts title="src/host.ts"
import { app, byId, stop, type Saved } from "./shared";

const room = await app.resumeHost().then((found) => found ?? app.host()).catch(stop);
let board: Saved = { shown: "", queue: [] };
let busy = true;
let restored = false;

/** Saves for this page first, then shows it to everyone. */
async function change(next: Saved) {
  busy = true;
  show();
  let problem: unknown;
  try {
    await room.checkpoint(next);
    board = next;
    await room.setState({ shown: next.shown });
  } catch (error) {
    problem = error;
  }
  busy = false;
  show();
  if (problem && room.connected) byId("status").textContent = `Not done: ${(problem as Error).message}`;
}

function show() {
  const usable = room.connected && !busy;
  byId("shown").textContent = board.shown || "Welcome";
  byId("queue").replaceChildren(...board.queue.map((text) => {
    const item = document.createElement("li");
    item.textContent = text;
    return item;
  }));
  byId("add").querySelector("button")!.disabled = !usable;
  byId<HTMLButtonElement>("next").disabled = !usable || board.queue.length === 0;
  const displays = [...room.players.values()].filter((display) => display.online).length;
  byId("status").textContent = room.connected ? `Displays connected: ${displays}` : "Reconnecting…";
}

byId("add").onsubmit = (event) => {
  event.preventDefault();
  const input = byId<HTMLInputElement>("text");
  void change({ ...board, queue: [...board.queue, input.value] });
  input.value = "";
};
byId("next").onclick = () => {
  const [shown, ...queue] = board.queue;
  if (shown !== undefined) void change({ shown, queue });
};

room.onChange(show);
// A save that was cut off may or may not have arrived. Saving again makes both copies certain.
// Not before the checkpoint is loaded, or an empty board would replace it.
room.onConnection((state) => void (state === "online" && restored && change(board)));
room.onClose((error) => void (byId("status").textContent = error.message));

const url = room.joinUrl("join/");
byId<HTMLAnchorElement>("link").href = url;
byId("link").textContent = url;

// After a reload there is a checkpoint. In a new room there is none yet.
const saved = await room.getCheckpoint().catch(stop);
board = saved?.data ?? board;
restored = true;
await change(board);
if (room.status === "restoring") await room.ready({ restart: saved === undefined });
```

The order inside `change` matters. `checkpoint` resolves once the relay has the new queue. Only then do the displays change. If the page is closed between the two lines, the next one restores the saved announcement and publishes it. In the opposite order, the displays could show an announcement that the control page still has in its queue, and it would be shown twice.

## 4. Run it

```sh
npm start
```

1. Open `http://localhost:4000/` and follow the link in a second tab. The display shows "Welcome".
2. Add "Doors open at 19:00" and "Please take your seats". The display does not change, because the queue is private.
3. Press **Show next**. Control page and display show "Doors open at 19:00".
4. Open the link once more in a third tab. This display joined late and still shows "Doors open at 19:00" at once.

Open each display from the link. If you duplicate a tab instead, the browser copies what the tab remembers, so the copy takes over the seat and the original shows that the room was opened somewhere else.

## 5. Reload everything

**Reload a display.** `app.resume` brings it back as the same participant, with the current state. The count on the control page does not grow.

**Reload the control page.** The queue and the announcement are still there, and the displays keep showing the text. What happens in between:

| | Control page | Displays |
| --- | --- | --- |
| While it loads | Gone. The relay keeps the room for 15 minutes. | Keep the state they have. `hostOnline` is false. |
| `resumeHost` | Gets the same room back. `room.status` is `restoring`. | Unchanged |
| `getCheckpoint`, `change` | Restores the queue and publishes the announcement | Unchanged |
| `ready` | `room.status` is `active` | `hostOnline` is true again |

`ready` rejects with `NOT_RESTORED` if the page has not loaded a checkpoint. This protects you from resuming a room with an empty page by mistake. `restart: true` switches that check off, here for the case that the page was reloaded before its first save.

**Restart the relay.** Press Ctrl+C and run `npm start` again. The rooms are gone, because by default the relay keeps them in memory. Start it with `npm start -- --data rooms.db` and repeat the experiment. Now control page and displays reconnect by themselves, with queue and announcement.

`sessionStorage` holds what a page needs to return, so closing the tab of the control page loses the room for it. Another tab or device can take over with a [recovery code](/docs/guides/take-over-a-room/), and gets the same checkpoint.

## Next steps

- [State](/docs/concepts/state/) explains revisions, limits and what each kind of state survives.
- [Share a list](/docs/tutorials/shared-list/) lets every device make changes.
- [Time](/docs/concepts/time/) is how displays change at the same moment instead of on arrival.
