---
title: Participant
description: Every method and event of a room on a participant's side, and what send returns.
---

`Participant` is a room as one participant sees it. You get one from [`app.join()`](/docs/reference/client/#appjoincode) or [`app.resume()`](/docs/reference/client/#appresumecode). The same object lasts as long as the app runs and the seat exists, through lost connections.

```ts title="participant.ts"
import { createClient } from "@connkit/sdk";

interface Show {
  input: { vote: { song: number } };
  output: { playing: { song: number }; thanks: null };
  state: { song: number; votes: number };
}
const app = createClient<Show>({ appId: "show" });
const participant = await app.join("K7M2QX");
```

| Task | Members |
| --- | --- |
| Exchange messages | [`send`](#participantsendevent-data), [`on`](#participantonevent-listener), [`nextInputId`](#participantnextinputid) |
| Public state | [`state`](#participantstate), [`onState`](#participantonstatelistener) |
| Questions | [`questions`](#participantquestions), [`onCollection`](#participantoncollectionlistener), [`onCollectionEnd`](#participantoncollectionendlistener) |
| The host | [`hostOnline`](#participanthostonline), [`onHostChange`](#participantonhostchangelistener) |
| Connection | [`connected`, `stats`, `clock`, `onConnection` and others](#connection), [`leave`](#participantleave) |

Every `on…` method returns an `Unsubscribe`, a function that removes the listener.

## Messages

### participant.send(event, data)

```ts
send(event: string, data: Data): SendResult
```

Sends an `input` event to the host. Participants cannot send to each other.

Nothing is queued: a message that cannot be sent now is dropped, not delivered late. Check the result if that matters.

Throws a `ConnKitError` if the message can never be sent: `INVALID_DATA` for an empty event name or data that cannot be written as JSON, `TOO_LARGE` for a name over 64 bytes or data over 16 KiB.

A participant may send 20 messages per second, with bursts of 40, and 64 KiB per second, with bursts of 512 KiB. Pings of the SDK and answers to questions count too. Beyond that the relay drops messages, and `onError` gets `RATE_LIMITED`. So never send with every measurement of a fast sensor, or directly from a browser's `input` or `pointermove` events. Send the latest value at intervals:

```ts title="throttle.ts"
import type { SendResult } from "@connkit/sdk";

/** Calls `send` with the latest value, at most every `ms`. */
export function latest<T>(send: (value: T) => SendResult, ms = 100) {
  let value: T;
  let timer: ReturnType<typeof setTimeout> | undefined;
  return (next: T) => {
    value = next;
    timer ??= setTimeout(() => {
      timer = undefined;
      send(value);
    }, ms);
  };
}
```

### SendResult

`send` returns one of these strings at once. It says what happened on this device, and not whether the message arrived.

| Value | Meaning |
| --- | --- |
| `"SENT"` | Handed to the connection. The relay or the network may still lose it. |
| `"DISCONNECTED"` | This device has no connection now |
| `"PAUSED"` | This device is connected, but the recipient is not: the host is away or restoring, or the participant is offline |
| `"BACKPRESSURE"` | More than 256 KiB are waiting to be sent. Send less often. |

To know that a message was processed, let the host answer it. If you need a confirmed answer that survives a lost connection, use a [poll or a box](/docs/reference/collections/).

### participant.on(event, listener)

```ts
on(event: string, listener: (data: Data) => void): Unsubscribe
```

Called for each `output` event of that name, whether the host sent it to everyone, to a group or to this participant alone. `data` is what the [validator](/docs/reference/client/#validators) returned.

### participant.nextInputId()

```ts
nextInputId(): string
```

A new ID for one action of the user. Put it into your data when you send the same action again after an outage, so that the host can ignore the repeat. IDs differ between devices, and after each `join` or `resume`.

```ts title="order.ts"
import { createClient } from "@connkit/sdk";

interface Orders {
  input: { order: { id: string; item: string } };
  output: { accepted: { id: string } };
}
const participant = await createClient<Orders>({ appId: "orders" }).join("K7M2QX");

const open = new Map<string, string>();
participant.on("accepted", ({ id }) => void open.delete(id));
const flush = () => {
  for (const [id, item] of open) participant.send("order", { id, item });
};
participant.onConnection((state) => void (state === "online" && flush()));
participant.onHostChange((online) => void (online && flush()));
const timer = setInterval(flush, 10_000); // For a loss that neither side noticed
participant.onClose(() => clearInterval(timer));
export function order(item: string) {
  const id = participant.nextInputId();
  open.set(id, item);
  participant.send("order", { id, item });
}
```

## Public state

### participant.state

What the host last published with [`setState`](/docs/reference/host-room/#roomsetstatedata), or `undefined` if it never did. It is there as soon as you have the participant.

If it fails your `state` validator, the previous value stays. This also applies to the state that comes with joining: `state` is then `undefined`, and `onError` does not report it, since no listener can exist yet.

### participant.onState(listener)

```ts
onState(listener: (state: State) => void): Unsubscribe
```

Called for each later state, also for one that was published while this device was reconnecting. Of several changes during an outage you get only the last.

:::caution
It is not called for the state that was there on joining. Read `participant.state` first:

```ts title="participant.ts"
declare function render(state: Show["state"] | undefined): void;
render(participant.state);
participant.onState(render);
```
:::

## Questions

### participant.questions

`readonly Question[]`. Open polls and boxes that this participant may answer, in the order in which they became available to them. See [`Question`](/docs/reference/collections/#question).

### participant.onCollection(listener)

```ts
onCollection(listener: (question: Question) => void): Unsubscribe
```

There is a question to show. Unlike `onState`, this is also called for those that were open already when this participant entered the room. It is called again after a reconnect, with the same object and up-to-date receipts, so your listener has to cope with a question that it shows already.

### participant.onCollectionEnd(listener)

```ts
onCollectionEnd(listener: (question: Question, reason: "closed" | "revoked") => void): Unsubscribe
```

The question takes no more answers from this participant. `closed`: its time ran out or the host closed it. `revoked`: the participant was taken out of the group it was meant for. If that happened while this device was offline, the reason is `closed` too.

```ts title="participant.ts"
import type { Question } from "@connkit/sdk";

declare function showQuestion(question: Question): void;
declare function hideQuestion(id: string): void;
participant.onCollection(showQuestion);
participant.onCollectionEnd((question) => hideQuestion(question.id));
```

## The host

### participant.hostOnline

`boolean`. False while the host is reconnecting, restoring or being replaced. Then `send` returns `PAUSED`. Questions can still be answered.

### participant.onHostChange(listener)

```ts
onHostChange(listener: (online: boolean) => void): Unsubscribe
```

`hostOnline` has changed. With `true`, the host may have missed messages, so send again what it still has to know. A short outage of your own connection can hide one of the host's.

## Connection

These work as they do for the host. The links lead to the details.

| Member | Type | Meaning |
| --- | --- | --- |
| `participant.id` | `string` | This participant's ID, which the host sees as `player.id`. It stays the same after `resume`. |
| `participant.sessionId` | `string` | The [room's ID](/docs/reference/host-room/#roomsessionid) at the relay |
| `participant.connected` | `boolean` | Whether this device is connected to the relay now |
| `participant.stats` | `ConnectionStats` | [State, round trip, unsent bytes and reconnects](/docs/reference/host-room/#roomstats) |
| `participant.clock` | `Clock` | [Relay time](/docs/reference/clock/) |
| `participant.onConnection(listener)` | `"online" \| "reconnecting"` | The connection was lost, or is [back](/docs/reference/host-room/#roomonconnectionlistener) |
| `participant.onError(listener)` | `ConnKitError` | The relay [refused a message](/docs/reference/host-room/#roomonerrorlistener), for example with `HOST_AWAY` or `RATE_LIMITED`, or a message failed validation |
| `participant.onClose(listener)` | `ConnKitError` | The seat is gone: `CLOSED`, `KICKED`, `EXPIRED` or `REPLACED`. Not called after your own `leave`. |
| `participant.onChange(listener)` | | Something that this object shows [may be different](/docs/reference/host-room/#roomonchangelistener) now |

```ts title="participant.ts"
declare function banner(text: string): void;
participant.onConnection((state) => banner(state === "online" ? "" : "Reconnecting…"));
participant.onHostChange((online) => banner(online ? "" : "Waiting for the host…"));
participant.onClose((error) => banner(error.message));
```

### participant.leave()

```ts
leave(): void
```

Gives up the seat. The host's `onLeave` is called, and `app.resume()` no longer finds the room. All listeners are removed, and `onClose` is not called.

It returns at once. The SDK repeats it in the background for up to a minute until the relay has confirmed it, as long as the app keeps running. Closing a tab or stopping a program does not leave the room: the relay keeps the seat for 90 s, in case the participant comes back.
