---
title: Client
description: createClient, its options and types, and the calls that open, join and return to a room.
---

A client knows your app and where its relay is. It does not connect by itself: each of its calls does, and gives you a room object. It works the same in a browser and, with [a few differences](#in-nodejs), in Node.js.

```ts title="app.ts"
import { createClient } from "@connkit/sdk";

interface Remote {
  input: { move: { slide: number } }; // Participants to the host
  output: { moved: { slide: number } }; // Host to participants
  state: { slide: number }; // What everyone sees
}
export const app = createClient<Remote>({ appId: "remote" });
```

| Call | Resolves to |
| --- | --- |
| [`app.host()`](#apphostoptions) | A new room, as [`HostRoom`](/docs/reference/host-room/) |
| [`app.join()`](#appjoincode) | A seat as a new participant, as [`Participant`](/docs/reference/participant/) |
| [`app.resume()`](#appresumecode) | The participant that this app was before, or `undefined` |
| [`app.resumeHost()`](#appresumehost) | The room that this app hosted before, or `undefined` |
| [`app.adopt()`](#appadoptcode-credential) | A running room, taken over from another device |

Attach your listeners in the same task in which you get the room, so directly after the `await`. What the relay has sent is delivered in the next task.

Every call rejects with a [`ConnKitError`](/docs/reference/errors/).

## createClient(options)

```ts
function createClient<A extends AppEvents>(options: ClientOptions<A>): Client<A>
```

Returns a `Client`. Throws a `TypeError` if `appId` is invalid, or if `endpoint` is not an `http` or `https` address. Outside of a browser there is no default for `endpoint`, so leaving it out also throws.

### ClientOptions

| Option | Type | Default | Meaning |
| --- | --- | --- | --- |
| `appId` | `string` | Required | 1 to 64 lowercase letters, digits and hyphens, not starting or ending with a hyphen. Rooms of different apps never mix, even with equal codes. The host and its participants use the same one. |
| `endpoint` | `string` | In a browser, the origin of the page. Required elsewhere. | Origin of the relay. A path in it is ignored. `connkit serve` [does not accept web pages of other origins](/docs/self-hosting/relay/#pages-from-another-origin). |
| `validate` | `Validators<A>` | None | Functions that check incoming data. See [Validators](#validators). |
| `checkpoint` | `CheckpointOptions<A>` | `{ schema: 0 }` | How this version of the host app saves its state. See [CheckpointOptions](#checkpointoptions). |
| `messages` | `Messages` | English | Replacement [error texts](/docs/reference/errors/#translate-messages) by code |
| `store` | `SessionStore \| null` | In a browser, the tab's `sessionStorage`. None elsewhere. | Where to keep what `resume` and `resumeHost` need. `null` keeps nothing. |

If `endpoint` is `https`, the SDK refuses a relay address that is not encrypted.

### AppEvents

The type parameter describes what the host and the participants exchange. An `interface` or a `type` of this shape fits:

```ts
type AppEvents = { input: object; output: object; state?: unknown; checkpoint?: unknown };
```

| Part | Direction | Used by |
| --- | --- | --- |
| `input` | Participants to host. Event name to the type of its data. | `participant.send`, `room.on` |
| `output` | Host to participants. Event name to the type of its data. | `room.broadcast`, `player.send`, `participant.on` |
| `state` | Host to everyone, the latest value only | `room.setState`, `participant.state` |
| `checkpoint` | Host to itself or its successor | `room.checkpoint`, `room.getCheckpoint` |

Data travels as JSON. Types that JSON would drop or change are compile errors when you send them: `Date`, `Map`, `Set`, `bigint`, `symbol`, functions, typed arrays, a bare `undefined`, and anything with a `toJSON` method. Optional properties are allowed. Use `null` for an event without data.

```ts title="rules.ts"
import { createClient } from "@connkit/sdk";

interface Events {
  input: {
    ping: null; // No data
    note: { text: string; color?: string }; // Optional properties are fine
    due: { at: Date }; // Compiles here, but cannot be sent
  };
  output: {};
}
const participant = await createClient<Events>({ appId: "notes" }).join("ABC234");
participant.send("ping", null);
participant.send("note", { text: "Hello" });
// @ts-expect-error JSON turns a Date into text. Send a number instead.
participant.send("due", { at: new Date() });
```

Event names take up to 64 bytes. One event's data takes up to 16 KiB of JSON.

These types describe your own apps only. Anyone who has the code can send anything, so check on the host what you receive.

Helper types for your own functions: `SendArgs<E>` is the union of `[event, data]` pairs of one direction, `StateOf<A>` and `CheckpointOf<A>` are the types of those two parts, or `unknown` if you left them out.

### Validators

`Validators<A>` holds optional functions under `input`, `output` and `state`. A `Validator<T>` takes `unknown` and returns the value, or throws. It must be synchronous. The `parse` function of a schema library fits.

```ts title="validated.ts"
import { createClient } from "@connkit/sdk";

interface Remote {
  input: { move: { slide: number } };
  output: {};
}
export const app = createClient<Remote>({
  appId: "remote",
  validate: {
    input: {
      move(data) {
        const { slide } = data as { slide?: unknown };
        if (!Number.isSafeInteger(slide)) throw new Error("Expected a slide number");
        return { slide: slide as number };
      },
    },
  },
});
```

- The host runs `input`. Participants run `output` and `state`.
- Listeners get what the validator returns.
- If it throws, the message is dropped and `onError` gets `INVALID_DATA`, with the name in `error.event`.
- An event without a validator is trusted to have its declared type.

See [Validate data](/docs/guides/validate-data/).

### CheckpointOptions

| Option | Type | Meaning |
| --- | --- | --- |
| `schema` | `number` | Version of the format in which this app saves, a whole number from 0. Raise it when older versions could no longer read the format. |
| `read` | `(data: unknown, schema: number) => CheckpointOf<A>` | Optional. Turns what was saved under any schema into the current format, or throws. Without it, only the same `schema` is accepted. |

Both apply in [`room.getCheckpoint()`](/docs/reference/host-room/#roomgetcheckpoint), which rejects with `INCOMPATIBLE` if the data does not fit.

### SessionStore

An object with the synchronous methods `getItem`, `setItem` and `removeItem` of the browser's `Storage`. The SDK keeps one entry per relay, app and role in it, so the newest room in a store replaces an older one of the same role.

In a browser the default is `sessionStorage`, which survives a reload and belongs to one tab. [In Node.js](#in-nodejs) nothing is kept unless you pass a store. If the browser blocks storage, rooms still work and only returning after a reload is lost.

:::caution
The entry contains the secret that identifies this participant or host. With a store that several tabs share, such as `localStorage`, a second tab that calls `resume` takes the seat and the first one is closed with `REPLACED`.
:::

## app.host(options?)

```ts
host(options?: HostOptions): Promise<HostRoom<A>>
```

Creates a room and resolves once others can join it.

| `HostOptions` | Type | Default | Meaning |
| --- | --- | --- | --- |
| `maxPlayers` | `number` | 100 on `connkit serve` | Seats besides the host. `connkit serve` allows 1 to 250. |
| `code` | `string` | Random, 6 characters | The [room code](/docs/concepts/rooms/) to use: 4 to 16 letters A to Z and digits. Case does not matter. |
| `accessKey` | `string` | None | An access key of a managed application, for reserved codes and for applications that require one. `connkit serve` ignores it. |

:::caution
An access key is a secret. Let the person who hosts enter it. Never put it into a page that others can load.
:::

If the relay cannot be reached or has an internal problem, the SDK makes three attempts before it rejects. A lost answer never creates a second room.

| Rejects with | When |
| --- | --- |
| `UNREACHABLE` | No usable answer in three attempts. Each waits up to 10 s for the relay's answer and 10 s for the connection. |
| `CODE_TAKEN` | Another room of this app has the `code` |
| `MALFORMED` | `maxPlayers` is out of range, or `code` cannot be a room code |
| `FULL`, `BUSY` | The relay has as many rooms, or connections, as it allows |
| `NOT_SAVED` | The relay could not store the room |
| `FORBIDDEN`, `INVALID_CREDENTIAL`, `LIMIT_REACHED`, `TOO_MANY_ROOMS`, `RATE_LIMITED` | Only from a managed relay, see [Errors](/docs/reference/errors/) |

```ts title="host.ts"
import { ConnKitError } from "@connkit/sdk";
import { app } from "./app";

async function open(code: string) {
  try {
    return await app.host({ code, maxPlayers: 20 });
  } catch (error) {
    // Somebody else has this code, so take a random one.
    if (error instanceof ConnKitError && error.code === "CODE_TAKEN") return app.host({ maxPlayers: 20 });
    throw error;
  }
}
const room = await open("DEMO");
console.log(room.code, room.joinUrl("join/"));
```

## app.join(code)

```ts
join(code: string): Promise<Participant<A>>
```

Enters a room as a new participant. Spaces around the code and its case do not matter.

It can take a while, so show that it is busy. For up to 30 s the SDK tries again while the relay cannot be reached or says that a later attempt can work, for example because it restarts or the host is away. Then it rejects with the last reason.

It never takes two seats for one call. If a call fails and you call it again with the same code on the same client, it asks for the same seat. Two calls at the same time are two participants.

`CLOSED` instead of `NOT_FOUND` tells the person that the code was not mistyped. The SDK knows that only if the relay gave it a seat or answered `HOST_AWAY` before.

| Rejects | With | When |
| --- | --- | --- |
| At once | `NOT_FOUND` | No room has this code, or it cannot be a code |
| | `CLOSED` | The code was right, but the room has ended since this call, or an earlier one that failed, found it |
| | `FULL` | Every seat is taken. Retryable, since a seat may become free, but waiting for that is up to the person. |
| | `KICKED` | The host removed this seat before the participant knew that it was in |
| After up to 30 s | `HOST_AWAY` | The host is reconnecting, restoring or handing over |
| | `UNREACHABLE`, `BUSY`, `NOT_SAVED`, `INTERNAL` | The relay did not get better in time |

```ts title="join.ts"
import { ConnKitError } from "@connkit/sdk";
import { app } from "./app";

declare function show(text: string, retry?: () => void): void;

export async function enter(code: string) {
  show("Joining…");
  try {
    const participant = await app.join(code);
    const render = (state: { slide: number } | undefined) => show(`Slide ${state?.slide ?? 1}`);
    render(participant.state); // onState only reports later changes.
    participant.onState(render);
  } catch (error) {
    if (!(error instanceof ConnKitError)) throw error;
    show(error.message, error.retryable ? () => enter(code) : undefined);
  }
}
```

## app.resume(code?)

```ts
resume(code?: string): Promise<Participant<A> | undefined>
```

Returns to the room that this app was in before it restarted, as the same participant. In a browser, that is after a reload or after the browser discarded the tab.

Resolves to `undefined`, without an error, if the `store` remembers no room, if that room or seat is over, or if it is not the room with this `code`. In a browser, pass the code of the link the page was opened with, so that the link leads where it says.

| Rejects with | When |
| --- | --- |
| `UNREACHABLE` | The relay did not answer. Unlike `join`, this does not wait and try again. The room stays remembered, so a later call can work. |
| `KICKED` | The host removed this participant. The room is forgotten. |

In a browser, a participant normally starts like this:

```ts title="start.ts"
import { app } from "./app";

const code = new URL(location.href).searchParams.get("code") ?? undefined;
const participant = (await app.resume(code)) ?? (code ? await app.join(code) : undefined);
```

The relay keeps a seat for 90 s after the connection is lost, and longer while the host is away.

## app.resumeHost()

```ts
resumeHost(): Promise<HostRoom<A> | undefined>
```

The same for a host. The room and its participants are kept and wait. What the host itself knew is gone unless it saved a checkpoint, so `room.status` is `restoring` until you call [`room.ready()`](/docs/reference/host-room/#roomreadyoptions).

| Rejects with | When |
| --- | --- |
| `UNREACHABLE` | The relay did not answer. Trying again makes sense. |
| `STALE_HOST` | Another device hosts the room now. Do not open a new room silently, or there are two hosts who both think that they run the event. |

```ts title="host-start.ts"
import { createClient } from "@connkit/sdk";

interface Counter {
  input: { add: null };
  output: {};
  state: number;
  checkpoint: number;
}
const app = createClient<Counter>({ appId: "counter", checkpoint: { schema: 1 } });

let room = await app.resumeHost();
let count = 0;
if (room) {
  const saved = await room.getCheckpoint();
  count = saved?.data ?? 0;
  await room.setState(count);
  await room.ready({ restart: saved === undefined });
} else {
  room = await app.host();
  await room.checkpoint(count);
}
```

`room.onJoin` is not called for participants who are already there. Read [`room.players`](/docs/reference/host-room/#roomplayers).

## app.adopt(code, credential)

```ts
adopt(code: string, credential: string): Promise<HostRoom<A>>
```

Makes this device the host of a running room. The `credential` comes from [`room.recoveryCode()`](/docs/reference/host-room/#roomrecoverycode) or [`room.transfer()`](/docs/reference/host-room/#roomtransfersave) on the other device. Case, spaces and dashes in it do not matter.

Afterwards the room is `restoring`, as after `resumeHost`. The previous host gets `STALE_HOST` in `onClose`.

| Rejects with | When |
| --- | --- |
| `NOT_FOUND` | No room has this code |
| `INVALID_CREDENTIAL` | The recovery code is wrong, was replaced or revoked, or the transfer code has expired or was used |
| `HOST_ACTIVE` | It is a recovery code, and the current host is connected, or came back less than 2 minutes ago and is restoring. Worth retrying: the relay needs up to 30 s to notice that a device is gone. |
| `STALE_HOST` | Another device took over first |
| `UNREACHABLE` | No usable answer in three attempts. Call it again with the same arguments: if the takeover had worked, you get the room. |

See [Take over a room](/docs/guides/take-over-a-room/).

## In Node.js

The SDK also runs in Node.js 24 or later, as a host or a participant. Use it for a host without a screen, a sensor or a test. Everything in this reference applies, with these differences:

| | In a browser | In Node.js |
| --- | --- | --- |
| `endpoint` | Defaults to the origin of the page | Required. `createClient` throws a `TypeError` without it. |
| Other origins | The relay has to [allow them](/docs/self-hosting/relay/#pages-from-another-origin) | No restriction |
| `store` | `sessionStorage` | None, so `resume` and `resumeHost` resolve to `undefined`. Pass a `store` if the program has to return after a restart. |
| Waking up | Checks the connection at once when the page is shown again or the network changes | No such events. Regular pings find a dead connection within seconds, and the SDK waits up to 8 s between attempts to reconnect. |
| `room.joinUrl(path)` | Relative to the current page | Relative to `endpoint` |
| The end | Closing the tab ends the connection | The connection keeps the process running until `leave` or `close`, or until the room is over |

This program has no web page. It reports a measurement to the room of a dashboard, and returns to its seat after a restart:

```ts title="sensor.ts"
import { createClient, type SessionStore } from "@connkit/sdk";

interface Sensors {
  input: { reading: { celsius: number } };
  output: {};
}
declare const store: SessionStore; // For example, one that reads and writes a file synchronously.
declare function measure(): number;

const app = createClient<Sensors>({ appId: "sensors", endpoint: "http://192.168.1.5:4000", store });
const participant = (await app.resume("LAB1")) ?? (await app.join("LAB1"));
const timer = setInterval(() => participant.send("reading", { celsius: measure() }), 1_000);
participant.onClose((error) => {
  clearInterval(timer);
  console.error(error.message);
});
```

`leave` and `close` return before the relay has confirmed them. Do not call `process.exit()` directly afterwards. Without other work, the process ends by itself once the relay has answered.

For other languages, see [Write a client](/docs/protocol/write-a-client/).

## Related

- [Reconnection](/docs/concepts/reconnection/) explains what happens between losing and restoring a connection.
- [Refusals](/docs/concepts/refusals/) explains `retryable`.
- [Identity](/docs/concepts/identity/) explains the secrets behind `resume` and `adopt`.
