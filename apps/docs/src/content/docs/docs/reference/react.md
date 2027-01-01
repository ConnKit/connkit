---
title: React
description: Connection, the hooks of @connkit/react, and the views they return.
---

`@connkit/react` is for web pages built with React. It needs React 18 or later and `@connkit/sdk`. It renders what a room shows. The room itself lives outside of React, so mounting, unmounting and rendering twice in strict mode neither create a room nor leave one.

```tsx title="Remote.tsx"
import { createClient, type Participant } from "@connkit/sdk";
import { Connection, useConnection, useParticipant } from "@connkit/react";

interface Remote {
  input: { move: { slide: number } };
  output: {};
  state: { slide: number };
}
const app = createClient<Remote>({ appId: "remote" });
const connection = new Connection<Participant<Remote>>();
void connection.open(() => app.resume());

export function Page() {
  const state = useConnection(connection);
  if (state.phase === "open") return <Controls participant={state.room} />;
  if (state.phase === "opening") return <p>Connecting…</p>;
  return <button onClick={() => connection.open(() => app.join("K7M2QX"))}>Join</button>;
}

function Controls({ participant }: { participant: Participant<Remote> }) {
  const { connected, hostOnline, state } = useParticipant(participant);
  const slide = state?.slide ?? 1;
  return (
    <button disabled={!connected || !hostOnline} onClick={() => participant.send("move", { slide: slide + 1 })}>
      Next after {slide}
    </button>
  );
}
```

| Export | Purpose |
| --- | --- |
| [`Connection`](#connection) | Holds one place in a room |
| [`useConnection`](#useconnectionconnection) | Where the page stands: idle, opening, open or ended |
| [`useHost`](#usehostroom) | What a host page shows of its room |
| [`useParticipant`](#useparticipantparticipant) | The same for a participant |
| [`useSubscription`](#usesubscriptionsubscribe-listener-deps) | Calls a function for each event while a component is mounted |

## Connection

```ts
new Connection<R>()
```

`R` is your `HostRoom<…>` or `Participant<…>` type. Create it once, normally as a constant of a module, and not in a component.

### connection.open(enter)

```ts
open(enter: () => Promise<R | undefined>): Promise<void>
```

Calls `enter`, which should return a room from one of the [client's calls](/docs/reference/client/), or `undefined` if there is none to return to. Does nothing if a room is open. If another `open` is under way, it returns the promise of that one and does not call `enter`.

It never rejects. A failure is in `state.error`. After a room has ended, you can open another one.

Attach your application's listeners inside `enter`, before it returns, so that they miss nothing:

```ts title="host.ts"
import { createClient, type HostRoom } from "@connkit/sdk";
import { Connection } from "@connkit/react";

interface Remote {
  input: { move: { slide: number } };
  output: {};
  state: { slide: number };
}
const app = createClient<Remote>({ appId: "remote" });
export const connection = new Connection<HostRoom<Remote>>();

void connection.open(async () => {
  const room = await app.host();
  room.on("move", (_player, { slide }) => void room.setState({ slide }).catch(console.warn));
  return room;
});
```

### connection.end()

```ts
end(): void
```

Closes the room for everyone if this page is the host, and otherwise leaves it. Does nothing unless the phase is `open`, so it does not stop an `open` that is under way.

### connection.state

`ConnectionState<R>`, one of these:

| `phase` | Other fields | Meaning |
| --- | --- | --- |
| `"idle"` | `error?: unknown` | Not in a room. `error` says why the last attempt failed, if there was one. |
| `"opening"` | | `enter` is running |
| `"open"` | `room: R` | In a room. Stays `open` while the connection is being restored. |
| `"ended"` | `error?: ConnKitError` | The room is over for this page. `error` says why, unless you ended it. |

The SDK has a type of the same name for the [state of a connection](/docs/reference/host-room/#roomstats), which is something else.

### connection.subscribe(listener)

```ts
subscribe(listener: () => void): () => void
```

Calls `listener` after each change of `state` and returns a function that stops it. `useConnection` uses it. You need it only outside of React.

## useConnection(connection)

```ts
function useConnection<R>(connection: Connection<R>): ConnectionState<R>
```

Returns `connection.state` and renders again when it changes.

## useHost(room)

```ts
function useHost<A extends AppEvents>(room: HostRoom<A>): HostView<A>
```

A snapshot of the room. The component renders again when any of it changes.

| `HostView` | Type | Meaning |
| --- | --- | --- |
| `connected` | `boolean` | As [`room.connected`](/docs/reference/host-room/#roomconnected) |
| `status` | `"active" \| "restoring"` | As [`room.status`](/docs/reference/host-room/#roomstatus) |
| `players` | `readonly PlayerView[]` | In joining order |
| `state` | `StateOf<A> \| undefined` | The public state |

`PlayerView` is `{ id: string; online: boolean; groups: readonly string[] }`. To act on one, get the object from the room: `room.players.get(id)?.kick()`.

Use this and not `room.players` in a component. A room changes in place, so React cannot see that it is different. All components of a page share one snapshot per room.

## useParticipant(participant)

```ts
function useParticipant<A extends AppEvents>(player: Participant<A>): ParticipantView<A>
```

| `ParticipantView` | Type | Meaning |
| --- | --- | --- |
| `connected` | `boolean` | This device is connected to the relay |
| `hostOnline` | `boolean` | As [`participant.hostOnline`](/docs/reference/participant/#participanthostonline) |
| `state` | `StateOf<A> \| undefined` | The public state, from the first render on |
| `questions` | `readonly QuestionView[]` | Open questions, in the order in which they became available to this participant |

`QuestionView` has `id`, `kind`, `prompt`, `choices`, `closesAt`, `submitted`, `remaining` and `submit(data)` of a [`Question`](/docs/reference/collections/#question).

```tsx title="Poll.tsx"
import type { Participant } from "@connkit/sdk";
import { useParticipant } from "@connkit/react";

declare function report(error: unknown): void;

export function Polls({ participant }: { participant: Participant }) {
  const { questions } = useParticipant(participant);
  return questions.map(({ id, prompt, choices, remaining, submit }) => (
    <fieldset key={id} disabled={remaining === 0}>
      <legend>{String(prompt)}</legend>
      {choices.map((choice) => (
        <button key={choice} onClick={() => submit(choice).catch(report)}>{choice}</button>
      ))}
    </fieldset>
  ));
}
```

## useSubscription(subscribe, listener, deps)

```ts
function useSubscription<T extends unknown[]>(
  subscribe: (listener: (...args: T) => void) => () => void,
  listener: (...args: T) => void,
  deps: readonly unknown[],
): void
```

Calls the latest `listener` for each event while the component is mounted. It subscribes again only when something in `deps` changes, so list there what `subscribe` uses. Fits every `on…` method of the SDK.

```tsx title="Chime.tsx"
import type { HostRoom, Player } from "@connkit/sdk";
import { useSubscription } from "@connkit/react";

declare function chime(): void;

export function Chime({ room, muted }: { room: HostRoom; muted: boolean }) {
  useSubscription<[Player]>((listener) => room.onJoin(listener), () => {
    if (!muted) chime();
  }, [room]);
  return null;
}
```

It is for effects such as a sound. What happens before mounting or after unmounting is not repeated. Keep what your application must not miss in listeners that you attach inside `connection.open`, or in the public state.

## Related

- [Use ConnKit with React](/docs/guides/react/) builds both pages.
- The [cards example](https://github.com/ConnKit/connkit/tree/main/examples/cards) uses all of this.
