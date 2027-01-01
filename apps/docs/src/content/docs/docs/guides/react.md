---
title: Use ConnKit with React
description: Keep the connection outside of components, render players and public state with hooks, and put app logic where it misses nothing.
---

A place in a room has to outlive components. If a component opened the room in an effect, unmounting or React's Strict Mode would open a second one or leave the first. `@connkit/react` therefore keeps the connection in an object outside of React, and gives you hooks that read from it.

`@connkit/react` is not on npm yet. In the repository, `examples/cards` shows a setup with React that builds and runs. It works with React 18 and later.

The bindings are for React in a browser. The example in this guide is a slide show with a remote. The host shows the slide, and participants can turn it.

## Define the app

This file has nothing to do with React:

```ts title="shared.ts"
import { createClient } from "@connkit/sdk";

export interface Slides {
  input: { turn: 1 | -1 };
  output: { applause: null };
  state: { slide: number };
}
export const SLIDES = 12;

export const app = createClient<Slides>({
  appId: "slides",
  validate: {
    input: {
      turn(data) {
        if (data !== 1 && data !== -1) throw new Error("Expected 1 or -1");
        return data;
      },
    },
  },
});

export const describe = (error: unknown) => (error instanceof Error ? error.message : String(error));
```

## Put the logic next to the connection

```ts title="hosting.ts"
import type { HostRoom } from "@connkit/sdk";
import { Connection } from "@connkit/react";
import { app, SLIDES, type Slides } from "./shared";

export const connection = new Connection<HostRoom<Slides>>();

/** Everything the app does with a room, whether or not a component shows it. */
async function attach(room: HostRoom<Slides>): Promise<HostRoom<Slides>> {
  let slide = room.state?.slide ?? 0; // Public state survives a reload of this page.
  room.on("turn", (_player, by) => {
    slide = Math.min(SLIDES - 1, Math.max(0, slide + by));
    room.setState({ slide }).catch(console.error);
  });
  const begin = async () => {
    await room.setState({ slide });
    // All there is to restore is the public state, so no checkpoint is needed.
    if (room.status === "restoring") await room.ready({ restart: true });
  };
  room.onConnection((state) => {
    if (state === "online") begin().catch(console.error);
  });
  await begin().catch(console.error); // If the connection was lost, the next "online" does it again.
  return room;
}

export const create = () => connection.open(async () => attach(await app.host()));

// Runs once when the page loads, not when a component mounts.
void connection.open(async () => {
  const room = await app.resumeHost();
  return room && attach(room);
});
```

`connection.open` runs your function and keeps the room that it returns.

- Add all listeners for app logic inside that function, before the first `await` that follows getting the room. Nothing is missed then.
- Once it has a room, return it even if a later step fails, as `attach` does. If it throws instead, the connection forgets a room that is still open on the relay.
- It may return `undefined`, which means that there is no room to return to.
- It never rejects. An error ends up in the connection's state.
- Calling it while a room is open or opening does nothing. Two quick clicks on "Create" open one room.

## Render the phase

```tsx title="Host.tsx"
import { StrictMode } from "react";
import type { HostRoom } from "@connkit/sdk";
import { useConnection, useHost } from "@connkit/react";
import { connection, create } from "./hosting";
import { describe, type Slides } from "./shared";

export function Page() {
  const state = useConnection(connection);
  if (state.phase === "opening") return <p role="status">Connecting…</p>;
  if (state.phase === "open") return <Presentation room={state.room} />;
  return (
    <>
      {state.error !== undefined && <p role="alert">{describe(state.error)}</p>}
      <button onClick={create}>{state.phase === "ended" ? "New room" : "Create a room"}</button>
    </>
  );
}

function Presentation({ room }: { room: HostRoom<Slides> }) {
  const { connected, players, state } = useHost(room);
  return (
    <>
      <p role="status">{connected ? `${players.filter(({ online }) => online).length} connected` : "Reconnecting…"}</p>
      <p>Join with {room.code} at {room.joinUrl("join/")}</p>
      <h1>Slide {(state?.slide ?? 0) + 1}</h1>
      <ul>
        {players.map(({ id, online }) => (
          <li key={id}>
            {id}{online ? "" : " (away)"}
            <button onClick={() => room.players.get(id)?.kick().catch(console.error)}>Remove</button>
          </li>
        ))}
      </ul>
      <button onClick={() => room.broadcast("applause", null)}>Applause</button>
      <button onClick={() => connection.end()}>End room</button>
    </>
  );
}

export const root = <StrictMode><Page /></StrictMode>;
```

| Phase | Meaning | Has |
| --- | --- | --- |
| `idle` | Not in a room. This is the start, and the result when opening failed or found nothing. | `error`, if it failed |
| `opening` | Your function is running | |
| `open` | In the room, also while the network is down | `room` |
| `ended` | Over for this page: closed, removed, expired or replaced | `error`, unless this page ended it |

The phase stays `open` while the SDK reconnects. Use `connected` from `useHost` or `useParticipant` to show that. After `idle` or `ended` you can call `open` again.

## Read the room with hooks

| Hook | Returns | Renders again when |
| --- | --- | --- |
| `useHost(room)` | `connected`, `status`, `players`, `state` | Any of them changes |
| `useParticipant(participant)` | `connected`, `hostOnline`, `state`, `questions` | Any of them changes |

Render from these values and not from `room.players` or `participant.state`. The room is one object that changes inside, so React cannot see that it changed. Use the room for what has an effect: `room.broadcast`, `player.kick`, `participant.send`.

An entry of `players` has `id`, `online` and `groups`. To send to one of them, look up the real object with `room.players.get(id)`.

The hooks do not render again for app events such as `turn`. What an event changes should be in the public state, or in a store of your own.

## Build the participant page

```tsx title="Remote.tsx"
import { useRef, useState, type FormEvent } from "react";
import type { Participant } from "@connkit/sdk";
import { Connection, useConnection, useParticipant, useSubscription } from "@connkit/react";
import { app, describe, type Slides } from "./shared";

const connection = new Connection<Participant<Slides>>();
const link = new URLSearchParams(location.search).get("code") ?? undefined;
void connection.open(() => app.resume(link));

export function Page() {
  const state = useConnection(connection);
  if (state.phase === "opening") return <p role="status">Connecting…</p>;
  if (state.phase === "open") return <Remote participant={state.room} />;
  const join = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const code = String(new FormData(event.currentTarget).get("code"));
    void connection.open(() => app.join(code));
  };
  return (
    <form onSubmit={join}>
      <label>Room code <input name="code" required defaultValue={link} /></label>
      <button>Join</button>
      {state.error !== undefined && <p role="alert">{describe(state.error)}</p>}
    </form>
  );
}

function Remote({ participant }: { participant: Participant<Slides> }) {
  const { connected, hostOnline, state } = useParticipant(participant);
  const [failed, setFailed] = useState(false);
  const sound = useRef<HTMLAudioElement>(null);

  useSubscription(
    (listener: (data: null) => void) => participant.on("applause", listener),
    () => void sound.current?.play().catch(() => {}),
    [participant],
  );

  const turn = (by: 1 | -1) => setFailed(participant.send("turn", by) !== "SENT");
  const ready = connected && hostOnline;
  return (
    <>
      <p role="status">
        {!connected ? "Reconnecting…" : !hostOnline ? "Waiting for the host…" : failed ? "Not sent. Try again." : `Slide ${(state?.slide ?? 0) + 1}`}
      </p>
      <button disabled={!ready} onClick={() => turn(-1)}>Back</button>
      <button disabled={!ready} onClick={() => turn(1)}>Next</button>
      <audio ref={sound} src="applause.mp3" />
    </>
  );
}
```

`state` is there on the first render, including what the host published before this page joined.

## Choose where logic goes

`useSubscription` calls your function for each event **while the component is mounted**. What arrives before or after is not repeated. That is right for a sound, a vibration or an animation. It is wrong for anything that must be counted or remembered.

| What | Where |
| --- | --- |
| React to inputs, decide, save | The function passed to `connection.open` |
| What every participant may see | `setState`, read with `useHost` or `useParticipant` |
| Private or host-only data | A store outside of React, as below |
| Sounds and animations | `useSubscription` |
| Open dialogs, text in a field | `useState` |

`useSubscription` takes the values that the first function uses in its third argument, like `useEffect`. The second function may use anything. Its latest version is always called.

## Keep private data in a store

A message with private data, such as a hand of cards, is not in the public state. Keep it in a small object that components can subscribe to:

```tsx title="notes.tsx"
import { useSyncExternalStore } from "react";
import type { Participant } from "@connkit/sdk";

interface Notes { input: object; output: { note: string } }

export class NoteStore {
  #note = "";
  readonly #listeners = new Set<() => void>();

  constructor(participant: Participant<Notes>) {
    participant.on("note", (note) => {
      this.#note = note; // A new value, never a change inside the old one.
      for (const listener of this.#listeners) listener();
    });
  }
  readonly read = () => this.#note;
  readonly subscribe = (listener: () => void) => {
    this.#listeners.add(listener);
    return () => void this.#listeners.delete(listener);
  };
}

export function Note({ store }: { store: NoteStore }) {
  return <p>{useSyncExternalStore(store.subscribe, store.read)}</p>;
}
```

Create the store in the function passed to `connection.open`. To find it from a component, keep it in a `WeakMap` with the room as the key, as `player.tsx` in the [cards example](https://github.com/ConnKit/connkit/tree/main/examples/cards/src) does. If you already use a state library, its store does the same job.

## Strict Mode and unmounting

In development, Strict Mode renders twice and mounts each component twice. That is harmless here, since components only read. Unmounting a component never leaves the room either, so you can change between routes freely.

If you want to call `open` in an effect, that works too. The second call finds the first one and does nothing. Do not end the connection in the effect's cleanup, or Strict Mode ends the room right after it was opened.

## End it

`connection.end()` leaves the room as a participant. As the host it **closes the room for everyone**. Call it from a button, never from a cleanup or an unload handler. A reload could not resume otherwise.

## Next steps

- [React reference](/docs/reference/react/) has every signature.
- [Handle disconnects](/docs/guides/handle-disconnects/) covers catching up and repeating actions.
- [Take over a room](/docs/guides/take-over-a-room/) adds checkpoints to the host.
