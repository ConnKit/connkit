---
title: Share a list
description: Let every device edit one packing list, with a host that merges the changes.
---

You build a packing list for browsers that several people edit at once. Anyone can add things, tick them off and remove them, and every device shows the same list.

ConnKit has no shared object that devices write to directly. Each device tells the host what it **wants to change**. The host applies these requests one after the other and publishes the result as public state.

| Direction | What | How |
| --- | --- | --- |
| Device to host | "Add socks", "item 3 is done" | `input` events |
| Host to all devices | The whole list | `setState` |
| Host to one device | "The list is full" | An `output` event |

Start with the project from [Installation](/docs/installation/) and replace its source files and pages with the ones below. [Keep screens in sync](/docs/tutorials/screens-in-sync/) introduces public state.

## 1. Define requests and the list

```ts title="src/shared.ts"
import { createClient } from "@connkit/sdk";

export type Item = { id: number; text: string; done: boolean };
interface List {
  input: {
    add: string;
    done: { id: number; done: boolean };
    remove: number;
  };
  output: { refused: string };
  /** `nextId` only goes up, so the ID of a removed item is never used again. */
  state: { items: Item[]; nextId: number };
}

export const MAX_TEXT = 80;
export const MAX_ITEMS = 50;

const id = (data: unknown): number => {
  if (!Number.isSafeInteger(data)) throw new Error("Expected an ID");
  return data as number;
};

export const app = createClient<List>({
  appId: "packing",
  validate: {
    input: {
      add(data) {
        if (typeof data !== "string" || data.trim() === "" || data.length > MAX_TEXT) throw new Error("Expected a short text");
        return data.trim();
      },
      done(data) {
        const { id: item, done } = data as Record<string, unknown>;
        if (typeof done !== "boolean") throw new Error("Expected true or false");
        return { id: id(item), done };
      },
      remove: id,
    },
  },
});

export const byId = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;

/** Shows why a page cannot start, and stops it. */
export function stop(error: unknown): never {
  byId("status").textContent = error instanceof Error ? error.message : String(error);
  throw error;
}
```

The request says `{ id: 3, done: true }` and not "toggle item 3". If two people tick the same item at the same moment, a toggle would untick it again. With the wanted value, the second request changes nothing.

Validators can return something other than what came in. Here `add` removes spaces around the text, so the rest of the code never sees them. A validator that throws for any reason refuses the input, so `done` does not need to check for `null` first.

## 2. Draw the list

Host and participants show the same thing, so both pages use one function. It only draws and reports what the person wants.

```ts title="src/view.ts"
import { byId, type Item } from "./shared";

export type Actions = {
  add(text: string): void;
  done(id: number, done: boolean): void;
  remove(id: number): void;
};

/** Connects the form. Call it once. */
export function listen(actions: Actions) {
  byId("add").onsubmit = (event) => {
    event.preventDefault();
    const input = byId<HTMLInputElement>("text");
    actions.add(input.value);
    input.value = "";
  };
}

export function draw(items: readonly Item[], usable: boolean, actions: Actions) {
  byId<HTMLFieldSetElement>("controls").disabled = !usable;
  byId("items").replaceChildren(...items.map(({ id, text, done }) => {
    const box = document.createElement("input");
    box.type = "checkbox";
    box.checked = done;
    box.onchange = () => actions.done(id, box.checked);
    const label = document.createElement("label");
    label.append(box, ` ${text}`); // As text. Someone may have typed HTML.
    const remove = document.createElement("button");
    remove.textContent = "Remove";
    remove.setAttribute("aria-label", `Remove ${text}`);
    remove.onclick = () => actions.remove(id);
    const item = document.createElement("li");
    item.append(label, " ", remove);
    return item;
  }));
}
```

Both pages have the same elements. Save this as the host page:

```html title="public/index.html"
<!doctype html>
<html lang="en">
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>Packing list</title>
  <style>
    body { font: 1.1rem system-ui; max-width: 30rem; margin: 2rem auto; padding: 0 1rem; }
    fieldset { border: 0; padding: 0; }
    ul { list-style: none; padding: 0; }
    button, input { font: inherit; }
  </style>
  <h1>Packing list</h1>
  <fieldset id="controls" disabled>
    <form id="add"><input id="text" aria-label="New item" maxlength="80" required> <button>Add</button></form>
    <ul id="items"></ul>
  </fieldset>
  <p id="status" role="status">Connecting…</p>
  <p><a id="link" target="_blank"></a></p>
  <script type="module" src="host.js"></script>
</html>
```

And this as the page for everyone else:

```html title="public/join/index.html"
<!doctype html>
<html lang="en">
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>Packing list</title>
  <style>
    body { font: 1.1rem system-ui; max-width: 30rem; margin: 2rem auto; padding: 0 1rem; }
    fieldset { border: 0; padding: 0; }
    ul { list-style: none; padding: 0; }
    button, input { font: inherit; }
  </style>
  <h1>Packing list</h1>
  <fieldset id="controls" disabled>
    <form id="add"><input id="text" aria-label="New item" maxlength="80" required> <button>Add</button></form>
    <ul id="items"></ul>
  </fieldset>
  <p id="status" role="status">Connecting…</p>
  <script type="module" src="../join.js"></script>
</html>
```

## 3. Merge on the host

```ts title="src/host.ts"
import { app, byId, MAX_ITEMS, stop, type Item } from "./shared";
import { draw, listen, type Actions } from "./view";

const room = await app.resumeHost().then((found) => found ?? app.host()).catch(stop);
// After a reload, the relay still has the list that everyone sees.
let items: Item[] = room.state?.items ?? [];
let nextId = room.state?.nextId ?? 1;
let problem = "";

/** False if there is no space. */
function add(text: string): boolean {
  if (items.length >= MAX_ITEMS) return false;
  change([...items, { id: nextId++, text, done: false }]);
  return true;
}
const done = (id: number, done: boolean) => change(items.map((item) => (item.id === id ? { ...item, done } : item)));
const remove = (id: number) => change(items.filter((item) => item.id !== id));

// Requests from the devices, and from the person at this page.
room.on("add", (player, text) => {
  if (!add(text)) player.send("refused", "The list is full.");
});
room.on("done", (_player, request) => done(request.id, request.done));
room.on("remove", (_player, id) => remove(id));
const actions: Actions = {
  add(text) {
    if (!add(text.trim())) byId("status").textContent = "The list is full.";
  },
  done,
  remove,
};
listen(actions);

function change(next: Item[]) {
  items = next;
  show();
  void publish();
}

let publishing = false;
let outdated = false;
/** One update at a time. Changes that arrive meanwhile go out together in the next one. */
async function publish() {
  outdated = true;
  if (publishing) return;
  publishing = true;
  try {
    while (outdated && room.connected) {
      outdated = false;
      await room.setState({ items, nextId });
    }
    problem = "";
  } catch (error) {
    problem = `Not everyone has the latest list: ${(error as Error).message}`;
  }
  publishing = false;
  show();
}

function show() {
  draw(items, room.status === "active", actions);
  byId("status").textContent = !room.connected ? "Reconnecting…" : problem || `Devices: ${room.players.size}`;
}

room.onChange(show);
room.onConnection((state) => void (state === "online" && publish()));
room.onClose((error) => void (byId("status").textContent = error.message));
room.onError((error) => console.warn(error.code, error.event)); // INVALID_DATA for what a validator refused.

const url = room.joinUrl("join/");
byId<HTMLAnchorElement>("link").href = url;
byId("link").textContent = url;
show();
await publish();
if (room.status === "restoring") await room.ready({ restart: true });
```

JavaScript runs one listener at a time, and the relay delivers inputs in one order. So `change` never meets a half-finished change from someone else, and no locking is needed.

`publish` sends the whole list each time. The relay stores it, gives it to everyone, and hands it to whoever joins later. If ten requests arrive while one update is on its way, a single further update covers them all.

A request can still be on its way when its item is removed. `nextId` keeps it from hitting a newer item that got the same number.

## 4. Send requests from the other devices

```ts title="src/join.ts"
import { app, byId, stop } from "./shared";
import { draw, listen, type Actions } from "./view";

const code = new URLSearchParams(location.search).get("code") ?? stop("Open the link from the host page.");
const me = await app.resume(code).then((found) => found ?? app.join(code)).catch(stop);

const actions: Actions = {
  add: (text) => me.send("add", text),
  done: (id, done) => me.send("done", { id, done }),
  remove: (id) => me.send("remove", id),
};
listen(actions);

function show() {
  const usable = me.connected && me.hostOnline;
  draw(me.state?.items ?? [], usable, actions);
  byId("status").textContent = usable ? "Connected" : me.connected ? "Waiting for the host…" : "Reconnecting…";
}

me.on("refused", (reason) => void (byId("status").textContent = reason));
me.onChange(show); // Connection, host and state.
me.onClose((error) => void (byId("status").textContent = error.message));
show();
```

This page holds no list of its own. It draws `me.state` and nothing else, so it cannot disagree with the others. The price is one round trip before a new item appears.

## 5. Run it

```sh
npm start
```

1. Open `http://localhost:4000/` and follow the link in two more tabs.
2. Add "Socks" in the second tab. All three show it.
3. Tick it in the third tab, and remove it on the host page. All three agree each time.
4. Add `<b>Tent</b>`. It appears as you typed it, because the page inserts it as text.
5. Add a few things, then reload the host page. The list is still there, and the other tabs can go on.

The host can restore from `room.state` because the list holds no secrets: everything it needs is public already. That is why it calls `ready` with `restart: true`, which means "I do not use a checkpoint". An app with private data needs one, as in the [previous tutorial](/docs/tutorials/screens-in-sync/#5-reload-everything).

Now see what validation does. The page itself cannot send anything wrong, but a changed copy of it could. Add this line to the end of `src/join.ts`, build again and reload that tab:

```ts
me.send("add", "x".repeat(1000));
```

No list changes, and the console of the host page shows `INVALID_DATA add`. Remove the line again.

## Why the host decides

If every device could write the list, two of them could do so at once, each without the other's change, and one change would be lost. Systems without a central place solve this with rules for merging that every device must follow. ConnKit has one host per room, so the merge is ordinary code in one place.

That has consequences:

- **No host, no changes.** While the host is gone, here because its page is closed or reloading, `hostOnline` is false and requests are refused. The list stays visible. The relay keeps the room for 15 minutes.
- **The list lives as long as the room.** ConnKit is not a database. To keep the list, let the host page save it, for example in `localStorage` or on a server of yours.
- **The whole list has a limit.** Public state may have 32 KiB of JSON. 50 items of 80 characters always fit. Keep such limits on the host, where nobody can get around them.
- **Everyone may do everything here.** To let only some people remove items, check `player` in the listener. See [Private messages and groups](/docs/guides/groups/).

## Next steps

- [Messages](/docs/concepts/messages/) explains order, and what happens to a message when a connection drops.
- [Validate data](/docs/guides/validate-data/) covers inputs and state in more depth.
- [Hosts and participants](/docs/concepts/hosts-and-participants/) describes who may do what in a room.
