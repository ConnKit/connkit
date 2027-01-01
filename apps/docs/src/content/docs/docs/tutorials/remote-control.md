---
title: Build a remote control
description: Turn a phone into the volume control of a screen, with events in both directions.
---

You build a small web app: a screen with a volume and a phone page that changes it. The volume can also be changed on the screen, and then the phone follows. On the way you meet the two kinds of events, and learn why the screen decides how loud it is.

Start with the project from [Installation](/docs/installation/), which has the SDK, the `connkit` command and the scripts `build` and `start`. Replace its source files and pages with the ones below. Add one package, to show a QR code:

```sh
npm install uqr
```

## 1. Define the events

The app on the screen is the **host**: it opens the room and holds the volume. The phone is a **participant**. Here both run in a browser. `input` events go from participants to the host, `output` events from the host to participants.

```ts title="src/shared.ts"
import { createClient } from "@connkit/sdk";

interface Remote {
  input: {
    /** Louder or quieter by this much. */
    step: number;
    /** Exactly this loud. */
    set: number;
  };
  output: { volume: number };
}

const number = (data: unknown): number => {
  if (typeof data !== "number") throw new Error("Expected a number");
  return data;
};

export const app = createClient<Remote>({
  appId: "remote",
  validate: { input: { step: number, set: number } },
});

export const byId = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;

/** Shows why a page cannot start, and stops it. */
export function stop(error: unknown): never {
  byId("status").textContent = error instanceof Error ? error.message : String(error);
  throw error;
}
```

Types disappear when the code is built, and anyone can change the page on their own phone. The validators run on the host for every input. If one throws, the input never reaches your code.

## 2. Make the screen

```html title="public/index.html"
<!doctype html>
<html lang="en">
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>Screen</title>
  <style>
    body { font: 1.5rem system-ui; max-width: 40rem; margin: 2rem auto; padding: 0 1rem; }
    progress { width: 100%; height: 3rem; }
    button { font: inherit; padding: 0.5rem 1.5rem; }
    #qr { width: 14rem; }
  </style>
  <h1>Volume <output id="volume"></output></h1>
  <progress id="bar" max="100" aria-label="Volume"></progress>
  <p><button id="down" disabled>Quieter</button> <button id="up" disabled>Louder</button></p>
  <p id="status" role="status">Opening a room…</p>
  <div id="qr"></div>
  <a id="link" target="_blank"></a>
  <script type="module" src="host.js"></script>
</html>
```

```ts title="src/host.ts"
import { renderSVG } from "uqr";
import { app, byId, stop } from "./shared";

const room = await app.resumeHost().then((found) => found ?? app.host({ maxPlayers: 1 })).catch(stop);
let volume = 50;

/** The only place that changes the volume. */
function change(wanted: number) {
  volume = Math.min(100, Math.max(0, Math.round(wanted)));
  show();
  room.broadcast("volume", volume);
}

function show() {
  byId("volume").textContent = `${volume}%`;
  byId<HTMLProgressElement>("bar").value = volume;
  const connected = [...room.players.values()].some((phone) => phone.online);
  byId("status").textContent = !room.connected ? "Reconnecting…" : connected ? "Phone connected" : "Scan the code with a phone";
}

room.on("step", (_phone, by) => change(volume + by));
room.on("set", (_phone, to) => change(to));
byId("down").onclick = () => change(volume - 10);
byId("up").onclick = () => change(volume + 10);

// Whoever arrives or comes back has missed what was sent before.
room.onJoin(() => change(volume));
room.onPresence((_phone, state) => void (state === "online" && change(volume)));
room.onConnection((state) => void (state === "online" && change(volume)));
room.onChange(show);
room.onClose((error) => void (byId("status").textContent = error.message));

const url = room.joinUrl("join/");
byId<HTMLAnchorElement>("link").href = url;
byId("link").textContent = url;
byId("qr").innerHTML = renderSVG(url); // Generated from our own link, so this is safe as HTML.
byId<HTMLButtonElement>("down").disabled = byId<HTMLButtonElement>("up").disabled = false;

change(volume);
if (room.status === "restoring") await room.ready({ restart: true });
```

Three things to notice:

- **The host limits the value.** A validator checks the shape of one message. Whether the result makes sense depends on the current volume, which only the host knows. The phone can ask for `+5000` and gets 100.
- **The phone never learns the volume by calculating it.** After each change the host sends the real one. If the phone added up its own presses, both would drift apart with the first lost message.
- **`maxPlayers: 1`** lets a single phone in. A second one is told that there is no space.

## 3. Make the remote

```html title="public/join/index.html"
<!doctype html>
<html lang="en">
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>Remote</title>
  <style>
    body { font: 1.5rem system-ui; text-align: center; margin: 2rem 1rem; }
    button { font: inherit; width: 100%; padding: 1.5rem; margin-bottom: 1rem; touch-action: manipulation; }
    input { width: 100%; }
  </style>
  <h1>Volume <output id="volume"></output></h1>
  <button id="up" disabled>Louder</button>
  <button id="down" disabled>Quieter</button>
  <input id="slider" type="range" max="100" aria-label="Volume" disabled>
  <p id="status" role="status">Joining…</p>
  <script type="module" src="../join.js"></script>
</html>
```

```ts title="src/join.ts"
import { app, byId, stop } from "./shared";

const code = new URLSearchParams(location.search).get("code") ?? stop("Scan the code on the screen.");
const phone = await app.resume(code).then((found) => found ?? app.join(code)).catch(stop);

function show() {
  const usable = phone.connected && phone.hostOnline;
  for (const id of ["up", "down", "slider"]) byId<HTMLButtonElement | HTMLInputElement>(id).disabled = !usable;
  byId("status").textContent = usable ? "Connected" : phone.connected ? "Waiting for the screen…" : "Reconnecting…";
}

phone.on("volume", (volume) => void (byId("volume").textContent = `${volume}%`));
phone.onChange(show);
phone.onClose((error) => void (byId("status").textContent = error.message));
byId("up").onclick = () => void phone.send("step", 10);
byId("down").onclick = () => void phone.send("step", -10);
show();
```

`app.join` can take a while. It keeps trying for up to 30 seconds if the screen or the relay is away, which is why the page starts with "Joining…".

## 4. Run it

```sh
npm start
```

Open `http://localhost:4000/`. The screen shows 50% and a QR code. Click the link below the code to open the remote in a second tab. You should see:

- The screen says "Phone connected", and the remote shows 50%.
- **Louder** on the remote changes both pages to 60%.
- **Quieter** on the screen changes both pages back to 50%.
- At 100%, pressing **Louder** changes nothing.

Now use a real phone. Stop the server with Ctrl+C and start it with `npm start -- --lan`, which opens it to your network without encryption. The restart ended the old room, so reload the screen to open a new one, and scan its code.

## 5. Add a slider

A slider fires dozens of `input` events per second. The relay accepts 20 messages per second from a participant, with bursts of 40, and refuses the rest. So send the newest value at most ten times per second. Add this to the end of the remote:

```ts title="src/join.ts"

const slider = byId<HTMLInputElement>("slider");
let heard = 50;
let wanted: number | undefined;
let waiting = false;

function flush() {
  waiting = wanted !== undefined;
  if (wanted === undefined) return void (slider.valueAsNumber = heard);
  phone.send("set", wanted);
  wanted = undefined;
  setTimeout(flush, 100);
}

slider.oninput = () => {
  wanted = slider.valueAsNumber;
  if (!waiting) flush();
};
phone.on("volume", (volume) => {
  heard = volume;
  if (!waiting) slider.valueAsNumber = volume; // Otherwise it would jump back under your finger.
});
```

The first value goes out at once, the ones in between are skipped, and the last one is always sent. Build again and drag the slider. The bar on the screen follows, and both pages agree when you let go.

This works because `set` carries the whole value, so a skipped one does not matter. Steps cannot be skipped like that, since each of them counts.

## 6. Break the connection

Try each of these while both pages are open:

| Do this | What you see |
| --- | --- |
| Reload the remote | It is connected again at the same volume. `app.resume` found the seat that this tab had. |
| Turn off the phone's Wi-Fi, change the volume on the screen, turn it on again | The buttons are disabled meanwhile. Then the remote catches up, because the host sends the volume on `onPresence`. |
| Reload the screen | The same room and code continue, and the phone stays. The volume is back at 50%. |
| Scan the code with a second phone | "There is no space left." |

Two results deserve an explanation. ConnKit restores the **connection** to the room, but in a browser, what your page kept in a variable is gone after a reload. `ready({ restart: true })` says that the host starts over on purpose. The [next tutorial](/docs/tutorials/screens-in-sync/) keeps the state too.

And nothing is queued. `send` returns `"SENT"` or the reason why the message was dropped. A press during an outage should not turn up the volume a minute later, so the remote disables its buttons instead.

A phone that disappears keeps its seat for 90 seconds, in case it comes back. If its network failed, the relay first needs up to 30 seconds to notice. With `maxPlayers: 1`, another phone has to wait that long.

## Next steps

- [Keep screens in sync](/docs/tutorials/screens-in-sync/) with state that late joiners get at once.
- [Messages](/docs/concepts/messages/) covers the results of `send`, limits and order.
- [Validate data](/docs/guides/validate-data/) shows validators for larger messages, also with a schema library.
