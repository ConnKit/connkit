---
title: Make timing fair
description: Open a round at the same moment on every device, rank inputs by arrival or with compensation, and know what the result can and cannot prove.
---

In a "who was first" round, two delays distort the result: the signal to start reaches some devices later than others, and so do the presses on their way back. ConnKit gives you a shared clock for the first and timestamps and measurements for the second. This guide uses both, in increasing order of effort. Stop at the step that is good enough for your event.

| Step | Removes | Good for |
| --- | --- | --- |
| [Scheduled opening](#open-at-the-same-moment) and arrival order | Different delays of the start signal | Most games on one Wi-Fi network |
| [Compensation](#compensate-for-slow-connections) | Part of the difference in the way back | Mixed connections, such as Wi-Fi and mobile data |

Times here are relay time: milliseconds on the relay's clock, which every device in the room estimates. They are not dates and cannot be compared with `Date.now()`. [Time](/docs/concepts/time/) explains the estimate.

## Define the messages

```ts title="shared.ts"
import { createClient } from "@connkit/sdk";

export interface Race {
  input: {
    press: { round: string };
    opened: { round: string; lateMs: number; synchronized: boolean };
  };
  output: {
    open: { round: string; at: number };
    result: { round: string; winners: string[] };
    cancelled: { round: string };
  };
}

const fields = (data: unknown) => data as Record<string, unknown>;
const round = (value: unknown): string => {
  if (typeof value !== "string" || value.length > 64) throw new Error("Expected a round");
  return value;
};

export const app = createClient<Race>({
  appId: "race",
  validate: {
    input: {
      press: (data) => ({ round: round(fields(data).round) }),
      opened(data) {
        const { lateMs, synchronized } = fields(data);
        if (typeof lateMs !== "number") throw new Error("Expected a number");
        return { round: round(fields(data).round), lateMs, synchronized: synchronized === true };
      },
    },
  },
});
```

## Open at the same moment

Do not broadcast "open now". Announce a time slightly in the future, so that the message has arrived everywhere when it comes:

```ts
const openAt = room.clock.now() + 500;
room.broadcast("open", { round: id, at: openAt });
```

Each participant waits for that time on the shared clock:

```ts title="participant.ts"
import type { Participant } from "@connkit/sdk";
import type { Race } from "./shared";

const button = document.querySelector("button")!;

export function play(participant: Participant<Race>): void {
  let current = "";
  let cancel = () => {};

  const stop = () => {
    cancel();
    current = "";
    button.disabled = true;
  };
  participant.on("open", ({ round, at }) => {
    stop();
    current = round;
    cancel = participant.clock.at(at, ({ lateMs, synchronized }) => {
      button.disabled = false;
      participant.send("opened", { round, lateMs, synchronized });
    });
  });
  participant.on("result", stop);
  participant.on("cancelled", stop);
  // The host cancels a round when it loses its connection, and cannot tell anyone then.
  participant.onHostChange(stop);
  participant.onConnection(stop); // Wait for the next round.

  button.onclick = () => {
    button.disabled = true;
    if (participant.send("press", { round: current }) !== "SENT") stop();
  };
}
```

- `lateMs` says how long after the time the callback ran. A browser tab in the background or a message that took more than 500 ms opens late. The host gets the report and can cancel the round if that is unfair. An honest app reports it. A modified one can report anything.
- `synchronized` is `false` if the device does not have a good estimate of the relay's clock yet, as in the first moments after joining or waking up.
- `clock.at` never fires after the relay has reset its clock, or after leaving.

Opening a button is not protection. A modified app can send `press` earlier, so the host compares each press with `openAt`.

## Rank by arrival

Every input comes with the time at which the relay received it and a number that goes up by one with each input in the room. Both are set by the relay. The host gets inputs in exactly this order, so the first valid press wins:

```ts
room.on("press", (player, { round }, { receivedAt }) => {
  if (round !== current || receivedAt < openAt) return; // Another round, or too early.
  current = undefined; // Closed before anything else is sent.
  room.broadcast("result", { round, winners: [player.id] });
});
```

Use `receivedAt`, not the time at which your listener runs. Presses can wait in the host app if it is busy, and the relay's time does not change by that.

Arrival order is simple and easy to explain: whoever reached the relay first. It favours devices with a fast connection.

## Compensate for slow connections

To estimate when a press was made, subtract the time it needed to the relay, which is about half of a round trip. The relay measures each round trip itself, so a device cannot state a false value. A modified client can still delay its answers to look slower, so limit what anyone can gain.

The steps:

1. **Before the round**, ask for everyone's round trip with `room.timing()` and keep those numbers for the whole round. If someone has none yet, rank this round by arrival. Compensating only some would be worse than none.
2. **At the first press**, do not decide. A press that arrives later may have been made earlier. Wait for a window longer than the largest correction.
3. **Close the window with `room.mark(deadline)`**, not with a timer. It resolves when the host has received every input that reached the relay up to the deadline. After a `setTimeout` a press could still be on its way from the relay to the host.
4. **Compare the estimates.** Call it a tie if they are closer than the estimate is exact.

```ts title="host.ts"
import type { HostRoom } from "@connkit/sdk";
import type { Race } from "./shared";

const LEAD_MS = 500;
/** Most that anyone can gain. */
const CAP_MS = 75;
/** Closer than this is a tie. */
const TIE_MS = 10;
/** Longer than both together. */
const WINDOW_MS = 100;

type Round = {
  id: string;
  openAt: number;
  /** One-way time by participant, fixed before the round. Undefined when ranking by arrival. */
  delays: Map<string, number> | undefined;
  presses: { id: string; at: number }[];
};

export function race(room: HostRoom<Race>): { open(): Promise<void>; cancel(): void } {
  let round: Round | undefined;
  const prefix = Math.random().toString(36).slice(2);
  let count = 0;

  const cancel = () => {
    if (!round) return;
    room.broadcast("cancelled", { round: round.id });
    round = undefined;
  };
  const decide = ({ id, presses }: Round) => {
    round = undefined;
    const first = Math.min(...presses.map(({ at }) => at));
    const winners = presses.filter(({ at }) => at - first <= TIE_MS).map((press) => press.id);
    room.broadcast("result", { round: id, winners });
  };

  room.on("press", (player, { round: id }, { receivedAt }) => {
    const current = round;
    if (!current || id !== current.id || receivedAt < current.openAt) return;
    if (current.presses.some((press) => press.id === player.id)) return;

    if (!current.delays) {
      current.presses.push({ id: player.id, at: receivedAt });
      return decide(current);
    }
    const delay = current.delays.get(player.id);
    if (delay === undefined) return; // Joined or reconnected during the round.
    const at = Math.max(current.openAt, receivedAt - Math.min(delay, CAP_MS));
    current.presses.push({ id: player.id, at });
    if (current.presses.length > 1) return;

    room.mark(receivedAt + WINDOW_MS).then(
      () => round === current && decide(current),
      () => round === current && cancel(), // The connection was lost, and perhaps a press with it.
    );
  });

  room.onPresence((player) => {
    round?.delays?.delete(player.id); // A new connection. The old measurement says nothing about it.
  });
  room.onConnection(cancel);
  let { epoch } = room.clock.status;
  room.clock.onChange((status) => {
    if (status.epoch === epoch) return;
    epoch = status.epoch;
    cancel(); // Times before and after cannot be compared.
  });

  return {
    async open() {
      const timing = await room.timing();
      const online = [...room.players.values()].filter((player) => player.online);
      const measured = online.every(({ id }) => timing.has(id));
      const openAt = room.clock.now() + LEAD_MS;
      round = {
        id: `${prefix}-${++count}`,
        openAt,
        delays: measured ? new Map(online.map(({ id }) => [id, timing.get(id)!.rttMs / 2])) : undefined,
        presses: [],
      };
      room.broadcast("open", { round: round.id, at: openAt });
    },
    cancel,
  };
}
```

Presses that arrive during the window and after the deadline cannot win, because `WINDOW_MS` is longer than `CAP_MS` and `TIE_MS` together.

Each input also carries `estimatedSentAt` and `uncertaintyMs`. They use the measurement at that moment, which can change during a round. They suit a display or a log. For ranking, use values that were fixed before anyone could press.

The [buzzer example](https://github.com/ConnKit/connkit/tree/main/examples/buzzer/src) has the same rules in `round.ts`, written as a pure function so that a saved round can be replayed and checked.

## Ties

Decide the rule before the event and tell people. Common choices are that all tied participants score, or that they play another round.

Do not break a tie by the smallest difference in the numbers. The relay records fractions of a millisecond, but that is far finer than the estimate. Each round trip from `room.timing()` comes with `jitterMs`, which shows how much it varies. If it is regularly above your tie margin, use a wider margin.

## Cancel when the basis is gone

| What happened | Why the round is spoiled |
| --- | --- |
| The host lost its connection | Presses may have been lost, including the first one. `mark` rejects. |
| The relay reset its clock (`clock.status.epoch` changed) | `openAt` belongs to another clock |
| A participant reconnected | Their press may be lost and their measurement is out of date. The code above continues without them. You can also cancel. |
| Someone reported a large `lateMs` | They had less time. Show it to the host and let a person decide. |

A broadcast does not leave a host that is disconnected. That is why the participant above also stops on `onHostChange`.

## Answers until a deadline

`mark` is also useful without ranking. For "answers count until 20:00 on the countdown", broadcast a closing time and then:

```ts
await room.mark(closesAt); // At most a minute ahead.
showResult(answers.filter(({ receivedAt }) => receivedAt <= closesAt));
```

Every input that reached the relay in time is now there. Later ones have a later `receivedAt`. If you do not need each answer at once, a [poll](/docs/guides/polls-and-answers/) has its own closing time and is simpler.

## What you cannot promise

- **Physical order.** The result says who reached the relay first, or who probably pressed first. Nobody measures the finger.
- **Equal devices.** The time from touch to event and from drawing to light differs between phones, screens and wireless headphones. The SDK cannot see it.
- **Exact compensation.** Half a round trip assumes that both directions take the same time. On mobile data and busy Wi-Fi they often do not.
- **Protection from cheating.** A modified app knows the opening time in advance and can press at that exact moment.

If money or a title depends on it, use identical wired devices, and even then a margin for ties.

## Next steps

- [Time](/docs/concepts/time/) explains synchronization and epochs.
- [Clock reference](/docs/reference/clock/) has all fields of `status` and `timing`.
- [Build a buzzer](/docs/tutorials/buzzer/) is a smaller start.
