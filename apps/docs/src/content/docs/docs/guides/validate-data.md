---
title: Validate data
description: Check messages, public state, checkpoints and answers at runtime, because TypeScript types do not.
---

The type you pass to `createClient` describes your own apps. It disappears when the code is compiled, and the relay does not know it. Anyone with the room code can send any JSON under any event name, so the host has to check what it receives.

## Add validators

Pass one function per event in `validate`. It gets the data as `unknown` and returns the typed value, or throws.

```ts title="shared.ts"
import { createClient, type Validator } from "@connkit/sdk";

export interface Lights {
  input: {
    brightness: { lamp: string; level: number };
    label: string;
  };
  output: { refused: { reason: string } };
  state: { levels: Record<string, number> };
}

const LAMPS = ["stage", "hall", "door"];

const record = (data: unknown): Record<string, unknown> => {
  if (typeof data !== "object" || data === null) throw new Error("Expected an object");
  return data as Record<string, unknown>;
};

const brightness: Validator<Lights["input"]["brightness"]> = (data) => {
  const { lamp, level } = record(data);
  if (typeof lamp !== "string" || !LAMPS.includes(lamp)) throw new Error("Unknown lamp");
  if (typeof level !== "number" || !(level >= 0 && level <= 1)) throw new Error("Expected a level from 0 to 1");
  return { lamp, level };
};

const label: Validator<string> = (data) => {
  if (typeof data !== "string") throw new Error("Expected text");
  const text = data.trim();
  if (text === "" || text.length > 40) throw new Error("Expected 1 to 40 characters");
  return text;
};

export const app = createClient<Lights>({
  appId: "lights",
  validate: { input: { brightness, label } },
});
```

Listeners receive what the validator returned, not what was sent. This has two uses:

- **Return a new object with the fields you know.** Extra fields then never reach your state or a checkpoint.
- **Normalize.** `label` above returns trimmed text.

Validators run synchronously. An `async` function does not work, because its promise would be passed to your listeners as the data.

## What to check

The relay limits one message to 16 KiB of JSON and a participant to 20 messages and 64 KiB per second. Everything else is up to you.

| Value | Check |
| --- | --- |
| Number | `typeof`, and the range. `Number.isSafeInteger` for counts and indexes. |
| Text | `typeof`, length, and whether blank text is allowed |
| Choice | That it is in your list |
| Array | `Array.isArray`, the length, and each element |
| Object used as a lookup | `Object.hasOwn(table, key)`, since `"constructor"` is a key of every object |

A validator sees only the data. It does not know who sent it or what is going on, so check the rest in the listener: whether this participant may do this, whether it is their turn, whether the item still exists.

```ts title="host.ts"
import { app } from "./shared";

const room = await app.host();
const levels: Record<string, number> = { stage: 0, hall: 0, door: 0 };

room.on("brightness", (player, { lamp, level }) => {
  if (!player.groups.includes("crew")) {
    player.send("refused", { reason: "Only the crew can change the lights" });
    return;
  }
  levels[lamp] = level;
  room.setState({ levels }).catch(console.error);
});

room.onError((error) => {
  if (error.code === "INVALID_DATA") console.warn(`Dropped a malformed "${error.event}"`);
  else console.warn(error.message);
});
```

Do not put an identity into the data, such as `{ playerId, level }`. The `player` argument comes from the relay and cannot be forged. A field in the data can.

## When a message is refused

If a validator throws:

1. No listener for the event is called.
2. `onError` gets a `ConnKitError` with the code `INVALID_DATA` and the event name in `error.event`.
3. The connection stays open, and the sender is not told.

The error does not say which participant sent the message, and it does not contain what the validator threw. To answer the sender, or to [remove](/docs/guides/security/#remove-a-participant) someone who keeps sending nonsense, let the validator return a value that stands for "invalid" and handle it in the listener.

An event without a validator is passed on as it came. An event without a listener is ignored.

## Use a schema library

A validator is a function from `unknown` to your type, which is what the `parse` function of most schema libraries does. With [Zod](https://zod.dev):

```ts
import { z } from "zod";

const Brightness = z.object({
  lamp: z.enum(["stage", "hall", "door"]),
  level: z.number().min(0).max(1),
});

export const app = createClient<Lights>({
  appId: "lights",
  validate: { input: { brightness: (data) => Brightness.parse(data) } },
});
```

You can also derive the event types from the schemas, for example `input: { brightness: z.infer<typeof Brightness> }`, and write each shape only once.

## Check what participants receive

`validate.output` and `validate.state` do the same on the participant's side.

```ts
validate: {
  output: { refused: (data) => ({ reason: String(record(data).reason) }) },
  state: readState, // (data: unknown) => Lights["state"]
}
```

You need them less. Messages to participants come only from the host, whom your app has to trust anyway. They help when a participant's app is older than the host's, for example in a browser tab that has been open since yesterday.

If `validate.state` throws, `participant.state` keeps the previous value, `onState` is not called, and `onError` gets `INVALID_DATA` without an event name.

:::note
The state that a participant gets on joining is checked before you can add a listener. If it does not pass, `participant.state` is `undefined` and no error is reported.
:::

## Data that `validate` does not cover

| Data | How to check it |
| --- | --- |
| Answers to a collection (`item.data`) | They are `unknown`. Check them where you read them. The relay enforces only the size, and for a poll that the answer is one of the choices. |
| A checkpoint | Only hosts can write one. Use `checkpoint.read` to convert or reject data from another version. See [Take over a room](/docs/guides/take-over-a-room/#change-the-format-of-the-checkpoint). |
| `question.prompt` on a participant | It is `Json`, written by the host |
| A room code from a web page's address or a form | `join` normalizes it and rejects with `NOT_FOUND` if it cannot be a code |

## Show input as text

This concerns apps that run in a browser. A validated name can still be `<img src=x onerror=…>`. It is a valid string, and it is dangerous only as HTML. Set it as text:

```ts title="render.ts"
declare const list: HTMLUListElement;

export function addLabel(label: string): void {
  const item = document.createElement("li");
  item.textContent = label; // Never innerHTML
  list.append(item);
}
```

React escapes text by itself, except in `dangerouslySetInnerHTML`. Be as careful with links: check that an address from a participant starts with `https:` before you use it as `href`, since `javascript:` addresses run code.

This applies on every page that shows the text. A name that the host publishes with `setState` reaches all participants.

## What the types catch

Within your own code the types do prevent mistakes. JSON has no `Date`, `Map`, `Set`, `bigint`, `undefined` or typed arrays, so `send`, `setState` and `checkpoint` do not compile with them. Send `date.getTime()` or `[...map]` instead. Without TypeScript, a `Date` arrives as a string and a `Map` as `{}`.

## Next steps

- [Security](/docs/guides/security/) lists what else the relay leaves to you.
- [Errors](/docs/reference/errors/) has every code.
- [Messages](/docs/concepts/messages/) explains delivery, order and limits.
