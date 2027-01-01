---
title: Build a buzzer
description: Build a quiz buzzer with names, rounds and a winner that survives reloads and lost connections.
---

You build a buzzer for a quiz, as a web app. The host opens a round, every phone gets a button, and the first press wins. Phones that join late, reload or lose their connection show the right thing by themselves.

Start with the project from [Installation](/docs/installation/) and replace its source files and pages with the ones below.

## 1. Define the round

Players send their name and their presses. What everyone should see is **public state**: the relay keeps the latest one and gives it to each phone, also to those that arrive later.

```ts title="src/shared.ts"
import { createClient } from "@connkit/sdk";

export type Round = {
  /** Goes up with every round and never back. */
  number: number;
  phase: "waiting" | "open" | "over";
  winner: string;
};
export interface Buzzer {
  input: {
    name: string;
    /** The number of the round that the player saw. */
    buzz: number;
  };
  output: object;
  state: Round;
}

export const app = createClient<Buzzer>({
  appId: "my-buzzer",
  validate: {
    input: {
      name(data) {
        if (typeof data !== "string" || data.trim() === "" || data.length > 20) throw new Error("Expected a name");
        return data.trim();
      },
      buzz(data) {
        if (!Number.isSafeInteger(data)) throw new Error("Expected a round");
        return data as number;
      },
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

A press carries the number of its round. Without it, a press that was still on its way when a round ended would count for the next one.

## 2. Make the host page

```html title="public/index.html"
<!doctype html>
<html lang="en">
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>Buzzer host</title>
  <style>
    body { font: 1.3rem system-ui; max-width: 40rem; margin: 2rem auto; padding: 0 1rem; }
    button { font: inherit; padding: 0.6rem 1.5rem; }
    .away { opacity: 0.5; }
  </style>
  <h1 id="status" role="status">Opening a room…</h1>
  <button id="open" disabled>Open round</button>
  <h2>Players</h2>
  <ul id="players"></ul>
  <p>Join at <a id="link" target="_blank"></a></p>
  <script type="module" src="host.js"></script>
</html>
```

```ts title="src/host.ts"
import { app, byId, stop, type Round } from "./shared";

const room = await app.resumeHost().then((found) => found ?? app.host()).catch(stop);
const names = new Map<string, string>();
const nameOf = (id: string) => names.get(id) ?? "Somebody";
// A winner is still shown after a reload, and the number goes on. A round that was open does not.
let round: Round = room.state?.phase === "over" ? room.state : { number: room.state?.number ?? 0, phase: "waiting", winner: "" };

function change(next: Round) {
  round = next; // At once, so that the next press already meets the new round.
  show();
  room.setState(next).catch((error: Error) => {
    if (room.connected) byId("status").textContent = `Not published: ${error.message}`;
  });
}

room.on("name", (player, name) => {
  names.set(player.id, name);
  show();
});
room.on("buzz", (player, number) => {
  if (round.phase !== "open" || number !== round.number) return;
  change({ ...round, phase: "over", winner: nameOf(player.id) });
});
byId("open").onclick = () => change({ number: round.number + 1, phase: "open", winner: "" });

function show() {
  const { phase, number, winner } = round;
  byId("status").textContent = !room.connected ? "Reconnecting…"
    : phase === "open" ? `Round ${number} is open` : phase === "over" ? `${winner} was first` : "Ready";
  byId<HTMLButtonElement>("open").disabled = phase === "open" || room.status !== "active" || !room.connected;
  byId("players").replaceChildren(...[...room.players.values()].map(({ id, online }) => {
    const item = document.createElement("li");
    item.textContent = nameOf(id);
    item.classList.toggle("away", !online);
    return item;
  }));
}

room.onChange(show);
room.onLeave(({ id }) => void names.delete(id));
room.onConnection((state) => {
  // Presses may have been lost, so nobody can win the open round fairly.
  if (state === "online") change(round.phase === "open" ? { ...round, phase: "waiting" } : round);
});
room.onClose((error) => void (byId("status").textContent = error.message));

const url = room.joinUrl("join/");
byId<HTMLAnchorElement>("link").href = url;
byId("link").textContent = url;
change(round);
if (room.status === "restoring") await room.ready({ restart: true });
```

The relay stamps and delivers presses one after the other, so the first `buzz` listener to run belongs to the first press that arrived. It closes the round before it does anything else. The second press finds `phase` changed and is ignored. There is never a second winner.

## 3. Make the player page

```html title="public/join/index.html"
<!doctype html>
<html lang="en">
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>Buzzer</title>
  <style>
    body { font: 1.3rem system-ui; text-align: center; margin: 2rem 1rem; }
    button, input { font: inherit; padding: 0.6rem 1rem; }
    #buzz { width: 16rem; height: 16rem; border: 0; border-radius: 50%; font-size: 3rem; background: #c8102e; color: #fff; touch-action: manipulation; }
    #buzz:disabled { opacity: 0.3; }
    [hidden] { display: none; }
  </style>
  <form id="form">
    <input id="name" aria-label="Your name" placeholder="Your name" maxlength="20" required>
    <button id="join" disabled>Join</button>
  </form>
  <button id="buzz" disabled hidden>Buzz</button>
  <p id="status" role="status"></p>
  <script type="module" src="../join.js"></script>
</html>
```

```ts title="src/join.ts"
import type { Participant } from "@connkit/sdk";
import { app, byId, stop, type Buzzer } from "./shared";

const code = new URLSearchParams(location.search).get("code") ?? stop("Open the link from the host page.");
const name = byId<HTMLInputElement>("name");
const join = byId<HTMLButtonElement>("join");
name.value = sessionStorage.getItem("name") ?? "";

// Before anything else, see whether this tab was in the room already.
const before = await app.resume(code).catch(stop);
if (before) play(before);
join.disabled = false;

byId("form").onsubmit = async (event) => {
  event.preventDefault();
  join.disabled = true;
  byId("status").textContent = "Joining…";
  try {
    const me = await app.join(code);
    sessionStorage.setItem("name", name.value);
    play(me);
  } catch (error) {
    byId("status").textContent = (error as Error).message;
  }
  join.disabled = false;
};

function play(me: Participant<Buzzer>) {
  const buzz = byId<HTMLButtonElement>("buzz");
  /** The round in which this player has pressed. */
  let pressed = 0;

  function show() {
    const round = me.state;
    const usable = me.connected && me.hostOnline;
    buzz.disabled = !usable || round?.phase !== "open" || pressed === round.number;
    byId("status").textContent = !me.connected ? "Reconnecting…"
      : !me.hostOnline ? "Waiting for the host…"
      : round?.phase === "over" ? `${round.winner} was first`
      : round?.phase !== "open" ? "Wait for the next round"
      : pressed === round.number ? "Sent" : "Now!";
  }

  buzz.onclick = () => {
    if (me.state && me.send("buzz", me.state.number) === "SENT") pressed = me.state.number;
    show();
  };

  const introduce = () => void me.send("name", name.value);
  me.onHostChange((online) => void (online && introduce())); // A reloaded host has forgotten the names.
  me.onConnection((state) => {
    if (state !== "online") return;
    pressed = 0; // The press may be lost. Pressing twice does no harm.
    introduce();
  });
  me.onChange(show);
  me.onClose((error) => {
    byId("status").textContent = error.message;
    byId("form").hidden = false;
    buzz.hidden = true;
  });

  byId("form").hidden = true;
  buzz.hidden = false;
  introduce();
  show();
}
```

The button follows from four facts: this phone is connected, the host is there, the round is open, and this player has not pressed in it. `show` checks all of them each time something changes, so there is no separate code for a phone that joins late. It gets the state on joining, and `show` runs at the end of `play`.

## 4. Play

```sh
npm start
```

Open `http://localhost:4000/` and follow the link in two more tabs. Join with a different name in each.

1. Both names appear on the host page. The phones say "Wait for the next round", and their buttons are disabled.
2. Press **Open round**. Both buttons light up.
3. Press **Buzz** in one tab. All three pages name the winner, and the other button is disabled.
4. Open the next round, then open the link in a fourth tab and join. The button works at once, although the round was open before.

For phones, use `npm start -- --lan`, reload the host page, and open its link on them.

## 5. Disturb a round

| Do this | What you see |
| --- | --- |
| Reload a player page | It is in the room again, without asking for the name. |
| Close a player tab | The name fades on the host page. After 90 seconds the relay gives the seat up and it disappears. |
| Reload the host page during a round | The phones say "Waiting for the host…", then "Wait for the next round". The names come back. The next round has the next number. |
| Cut the host's network during a round | The round is over for everyone once the host is back, because presses may have been lost. |

The last rule is a decision of this app, not of ConnKit. ConnKit tells you that the connection was gone. Only you know whether a round can go on after that.

## Is the first press really the first?

It is the first that **reached the relay**. Someone with a slow connection presses first and still loses. Phones also enable the button when the state arrives, which is not the same moment on each of them. For a game among friends this is fine.

[Make timing fair](/docs/guides/fair-timing/) shows how to open the round at the same relay time everywhere, and how to allow for network delay. The [buzzer example](/docs/examples/#buzzer) does both.

## Next steps

- [Make timing fair](/docs/guides/fair-timing/) for rounds where milliseconds matter.
- [Handle disconnects](/docs/guides/handle-disconnects/) covers every state a page can be in.
- [Ask polls and collect answers](/docs/guides/polls-and-answers/) let the relay count, for questions to a large audience.
