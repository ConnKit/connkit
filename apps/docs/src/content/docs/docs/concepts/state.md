---
title: State and checkpoints
description: What everyone sees, what only the host saves, and what survives the loss of a device or the relay.
---

Messages are gone once they are delivered. For everything that should last longer, the relay keeps two documents for each room:

- The **public state** is what every participant may know, such as the current slide or the scores. Each of them always has the latest version.
- The **checkpoint** is what a host needs to go on, such as the cards in each hand. Only a host can read it.

| | Message | Public state | Checkpoint |
| --- | --- | --- | --- |
| Written with | `send`, `broadcast` | `room.setState(data)` | `room.checkpoint(data)` |
| Who gets it | Whoever is connected at that moment | Every participant, also those who come later | The host, or the one after it, on request |
| How much is kept | Nothing | The latest version | The latest version |
| Largest size as JSON | 16 KiB | 32 KiB | 256 KiB |
| Confirmed by the relay | No | Yes | Yes |
| Good for | A press, a sound, a private reply | What is on the screen | Anything a new host would have to know |

Both documents are replaced as a whole. There is no merging and no way to change a single field. Only the host writes them, so changes by two devices never have to be combined.

## Public state

```ts title="app.ts"
import { createClient } from "@connkit/sdk";

interface Kitchen {
  input: { done: { order: number } };
  output: {};
  state: { orders: { number: number; done: boolean }[] };
}
export const app = createClient<Kitchen>({ appId: "kitchen" });
```

```ts title="host.ts"
import { app } from "./app";

const room = await app.host({ code: "GALA42" }); // Without it you get a random code.
let orders = [{ number: 1, done: false }, { number: 2, done: false }];

const publish = () => room.setState({ orders });
room.on("done", (_player, { order }) => {
  orders = orders.map((entry) => (entry.number === order ? { ...entry, done: true } : entry));
  publish().catch(console.error);
});
await publish();
```

```ts title="screen.ts"
import { app } from "./app";

declare function render(orders: { number: number; done: boolean }[]): void;

const screen = await app.join("GALA42");
screen.onState(({ orders }) => render(orders));
if (screen.state) render(screen.state.orders);
```

**Read `state` once, then listen.** A participant gets the state together with its welcome, so `player.state` is there as soon as `join()` resolves. `onState` reports changes after that. It is not called for the state that was already there. `player.state` is `undefined` if the host has never set one.

After a reconnect, `onState` is called if the state changed in the meantime.

If a participant has a [`validate.state`](/docs/guides/validate-data/) function and it refuses an update, it keeps the state it had, and `onError` gets `INVALID_DATA`. If it refuses the state that was there on joining, `player.state` is `undefined` and nothing is reported.

Everyone in the room can read all of the public state, whatever your app shows. For something that only a few may know, use messages to them, and repeat those when they come back.

### How often to write

Each `setState` sends the whole document to every participant. A few updates a second are fine. For a slider or a pointer, limit how often you write, for example with the [throttle function](/docs/concepts/messages/#limits) in Messages, or send small messages while it moves and the state when it stops.

Calls run one after the other, in order. Each sends the data as it was at the time of the call. Do not change the object afterwards: `room.state` returns that same object, so the host would see a state that nobody else has. Make a new one, as `map` does above.

## Checkpoints

A checkpoint is for the moment when the host app loses its memory: a crash, a restart, a reload in the browser, a laptop that stops working. The next host reads it and goes on.

The example works the same in a browser and in Node.js. In Node.js, also set `endpoint`, and a `store` so that `resumeHost()` finds the room after a restart.

```ts title="quiz.ts"
import { createClient } from "@connkit/sdk";

interface Quiz {
  input: { answer: { round: number; text: string } };
  output: { counted: { round: number } };
  state: { round: number };
  checkpoint: { round: number; answers: Record<string, string> }; // By participant ID
}
const app = createClient<Quiz>({ appId: "quiz", checkpoint: { schema: 1 } });

const returning = await app.resumeHost();
const room = returning ?? (await app.host());
let game: Quiz["checkpoint"] = { round: 1, answers: {} };

room.on("answer", async (player, { round, text }) => {
  if (round !== game.round) return;
  game.answers[player.id] = text;
  try {
    await room.checkpoint(game); // Save first.
    player.send("counted", { round }); // Then tell.
  } catch (error) {
    console.error("Not saved", error); // Tell nobody. See below.
  }
});

if (returning) {
  const saved = await room.getCheckpoint();
  if (saved) game = saved.data;
  await room.setState({ round: game.round });
  await room.ready({ restart: !saved });
}
```

**Save first, then tell.** If you tell a participant that an answer counts and the host dies before the checkpoint is stored, the next host does not know about it. Wait for `checkpoint()` before you announce anything that must not be taken back.

What happened after the last checkpoint is lost with the host. ConnKit cannot know whether you save often enough.

Store facts, not clock readings. Relay time can start again when the relay restarts, so save "12 seconds left" and not "ends at 48210". See [Time](/docs/concepts/time/#when-the-relays-time-starts-again).

### If saving fails

| Error | Was it stored? | What to do |
| --- | --- | --- |
| `NOT_SAVED` | No. The relay has what it had before. | Try again. The disk may be full. |
| `RATE_LIMITED` | No | Write less often, or less. A host may send 1 MiB per second, with bursts of 4 MiB. |
| `TOO_LARGE`, `INVALID_DATA` | No. It was not sent. | Save less, or only what JSON can hold |
| `DISCONNECTED`, `UNREACHABLE` | Perhaps | Tell nobody. Save the current state again once connected. |
| `CONFLICT` | No. Something else is stored than this host thought. | Save the current state again |

The same goes for `setState`.

### Revisions

Each write of a document raises its revision by one, starting at 1. The writer states which revision it replaces, and the relay refuses the write with `CONFLICT` if another one is stored. The SDK does this for you. When the outcome of a write is unknown, it asks for the stored revision before the next one. So you will hardly ever see `CONFLICT`. It exists so that an old write that was stuck somewhere cannot replace a newer one.

A host that has been replaced cannot write at all. It gets `STALE_HOST` in `onClose`.

## Versions of your app

The app that reads a checkpoint can be newer than the one that wrote it, for example if you publish an update while a room is open. `schema` is the version of your format:

```ts
const app = createClient<Quiz>({
  appId: "quiz",
  checkpoint: {
    schema: 2,
    read(data, schema) {
      if (schema === 1) return { ...(data as SavedV1), round: 1 };
      if (schema === 2) return data as Saved;
      throw new Error("Unknown schema");
    },
  },
});
```

- Without `read`, `getCheckpoint()` accepts only data with the same `schema` and rejects with `INCOMPATIBLE` otherwise.
- With `read`, every checkpoint goes through it, also one with the current number. Return the data in the current format, or throw.
- After `INCOMPATIBLE`, `ready()` rejects with `NOT_RESTORED`. That keeps an app that knows nothing from taking over. If you want to begin anew, say so with `ready({ restart: true })`.

`read` is for checkpoints only. Participants are not told the schema of the public state. If old and new versions of a participant can be in a room at the same time, add fields and do not change the meaning of existing ones.

## What a confirmation is worth

`room.durability` tells what a resolved `checkpoint()` or `setState()` survives. So does a submitted answer to a poll:

| | `"memory"` | `"disk"` |
| --- | --- | --- |
| Loss of the host device | Survives | Survives |
| Restart or crash of the relay | Lost, and the room with it | Survives |
| Sudden power loss | Lost | Survives, if the drive had really written what it reported as written |
| End of the room | Deleted | Deleted |

The `connkit` command keeps rooms in memory. Start it with `--data <file>` for `"disk"`. See [Keep rooms through a restart](/docs/self-hosting/restarts/).

If the relay runs on the same laptop as the host, losing that laptop loses both.

Neither document is encrypted in the file. Do not put in anything you would not write to that disk.

## Next steps

- [Reconnection](/docs/concepts/reconnection/) explains when an app has to restore itself.
- [Take over a room](/docs/guides/take-over-a-room/) uses a checkpoint on a second device.
- [Screens in sync](/docs/tutorials/screens-in-sync/) builds an app on public state.
