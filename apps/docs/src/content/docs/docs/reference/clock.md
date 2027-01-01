---
title: Clock
description: Relay time on every device, scheduled callbacks and the quality of the estimate.
---

`room.clock` and `participant.clock` estimate the relay's clock. All devices in a room can name the same moment, whatever their own clocks say.

```ts title="countdown.ts"
import { createClient } from "@connkit/sdk";

interface Race {
  input: {};
  output: { start: { at: number } };
}
declare function go(): void;
const app = createClient<Race>({ appId: "race" });

// Host
const room = await app.host();

// Participant, on another device
const participant = await app.join(room.code);
participant.on("start", ({ at }) => participant.clock.at(at, go));

// Host, once everyone is there. Leave enough time for the message to reach them.
room.broadcast("start", { at: room.clock.now() + 3_000 });
```

Relay time is a number of milliseconds since an arbitrary start. It is not the time of day, so do not pass it to `new Date()` and do not compare it with `Date.now()`. Two values in the SDK are wall-clock times instead, since they can come from before a restart: `savedAt` of a checkpoint and `at` of an answer.

## clock.now()

```ts
now(): number
```

Relay time in milliseconds, with fractions. Usable as soon as you have a room, but rough until `status.synchronized` is true. Estimates improve, so the value can step slightly, also backwards.

## clock.at(time, run)

```ts
at(time: number, run: (fired: Fired) => void): Unsubscribe
```

Runs a function once at a relay time, or as soon as possible if that time has passed. Returns a function that cancels it. If the estimate improves meanwhile, the timer is adjusted.

It never runs after the room has ended. If the relay's time base was [reset](#clockstatus), it is cancelled when the device connects again and learns of it, so plan again then. During the outage itself it can still run. Cancel it in `onConnection` if it must not.

| `Fired` | Type | Meaning |
| --- | --- | --- |
| `lateMs` | `number` | How long after `time` the function ran, by the same estimate. 0 or more. |
| `synchronized` | `boolean` | Whether the clock could be trusted then |

Check `lateMs` for effects that make no sense when late, for example after a phone was locked:

```ts
participant.clock.at(at, ({ lateMs }) => {
  if (lateMs < 100) beep();
  showRunning();
});
```

It uses the timers of the browser or of Node.js. They are often late by a few milliseconds, and much later in a background tab. This is not precise enough to play the same sound on several devices without an audible offset.

## clock.status

```ts
readonly status: ClockStatus
```

A new object with each read.

| `ClockStatus` | Type | Meaning |
| --- | --- | --- |
| `synchronized` | `boolean` | False until three samples have arrived, which takes a fraction of a second on a good network. False again after 30 s without one, after a browser page was in the background, and after the device slept, until new samples arrive. |
| `epoch` | `string` | Identifies the relay's time base. It changes if the relay restarts. Times from different epochs cannot be compared. |
| `rttMs` | `number \| null` | Estimated round trip between this device and the relay. Not a measure of clock error. |
| `jitterMs` | `number \| null` | How much the round trip varies |
| `uncertaintyMs` | `number \| null` | Largest error `now()` can have because the way there and the way back take different times. It does not include delays of the screen, the touch sensor or the device's own clock. |
| `ageMs` | `number \| null` | Time since the newest usable sample |

`rttMs`, `jitterMs` and `uncertaintyMs` are `null` before the first estimate, and `ageMs` before the first sample.

## clock.onChange(listener)

```ts
onChange(listener: (status: ClockStatus) => void): Unsubscribe
```

Called when synchronization is gained or lost, or the epoch changed. Not called for each improved estimate. `Unsubscribe` is a function without arguments that removes the listener.

```ts title="status.ts"
import type { Clock } from "@connkit/sdk";

declare const label: HTMLElement;
export function showQuality(clock: Clock) {
  const show = () => void (label.textContent = clock.status.synchronized ? "In sync" : "Synchronizing…");
  show();
  return clock.onChange(show);
}
```

## Times elsewhere in the SDK

| Value | Clock |
| --- | --- |
| `timing.receivedAt`, `timing.estimatedSentAt` in [`room.on`](/docs/reference/host-room/#roomonevent-listener) | Relay time |
| `deadline` in [`room.mark`](/docs/reference/host-room/#roommarkdeadline) | Relay time |
| `closesAt`, `expiresAt` of [collections](/docs/reference/collections/) | Relay time |
| `savedAt` of a [checkpoint](/docs/reference/host-room/#roomgetcheckpoint), `at` of an [answer](/docs/reference/collections/#boxreadoptions) | Wall clock of the relay, comparable with `Date.now()` if both clocks are set correctly |

## Related

- [Time](/docs/concepts/time/) explains the estimate.
- [Fair timing](/docs/guides/fair-timing/) uses it to decide who was first.
