---
title: Versions and compatibility
description: What happens when apps, SDK and relay are of different ages, and how to change your own app during an event.
---

Three things can change at different times: the relay, the version of the SDK in your app, and the app itself. This page tells how they get along.

:::caution
ConnKit has no release yet. The packages are at version 0.0.0, and names and behavior of the SDK can still change without notice. What follows describes how the protocol is built, not a promise about future versions. See [Status](/docs/project/status/).
:::

Until there are releases, use the SDK and the relay from the same commit.

## The protocol version

Each WebSocket frame has `"v": 1`, and the HTTP paths begin with `/v1/`. The number changes only if old clients could no longer understand the relay, or the other way round.

A relay refuses a frame with another number with `VERSION_UNSUPPORTED`. That is final, and means that the app needs a newer SDK. In a browser the page contains the SDK, so a reload is enough if you have published a new one. The default message says so. Elsewhere, replace it with [`messages`](/docs/concepts/refusals/#the-shape-of-an-error) and have the program updated.

## Changes within version 1

Everything else is added so that an older side can ignore it:

| What is new | What an older side does |
| --- | --- |
| A field in a frame or an answer | Ignores it |
| An operation from the relay | The client ignores it |
| An operation from a client | The relay refuses it with `UNKNOWN_OP`. The connection stays. |
| An error code | The client reports `INTERNAL` and goes by `retryable` |

There is one exception to the first row. A client's `send` must not contain `from`, `seq`, `epoch`, `receivedAt`, `estimatedSentAt` or `uncertaintyMs`, because only the relay may state these. The relay refuses such a message with `FORBIDDEN` instead of ignoring the field. This is about the frame. Your own data can have fields with any name.

If you write a client, follow the same rules. [Write a client](/docs/protocol/write-a-client/) explains how, and the fixtures in the repository let you check it.

## Older relays and clients

Three additions are recent enough to matter if you run an older commit on one side.

**The `retryable` flag in HTTP refusals.** WebSocket errors have always had it. HTTP refusals did not at first.

| | New relay | Relay from before the flag |
| --- | --- | --- |
| **New SDK** | Goes by the flag | Goes by the usual value of the code. An unknown code counts as "the relay cannot be reached". |
| **SDK from before the flag** | Goes by the code. It keeps trying on a code that it does not know, even if the flag says final. | As it always did |

Such an older relay also says `FULL` when it is only busy, for which there is the separate code `BUSY` now. `join()` then fails at once instead of waiting.

**Join keys.** With a [join key](/docs/concepts/identity/#create-and-join-keys) the SDK can ask again for the same seat. A relay that knows them says `keyed: true` in its answer. If that is missing, the SDK does not repeat a join once it has tried to open the WebSocket, except when its ticket was too old. It could otherwise take two seats. So with an old relay, `join()` can fail where it would otherwise have tried again.

**`CLOSED` for a device that comes back.** A relay tells it that the host has ended the room. An older relay says `EXPIRED`. Both are final, and every SDK stops at either.

## Changes of your own app

ConnKit does not know which version of your app a device runs. Old and new versions can be in one room, such as a web page that was opened before your update, or a sensor that nobody has updated for a year.

**Messages.** Both sides must be able to read what the other sends.

- Add fields, and treat a missing one as normal.
- Do not change what an existing field means. Use a new event name instead.
- An event without a listener is dropped without an error, so new events do not hurt old versions.
- A strict [`validate`](/docs/guides/validate-data/) function that refuses unknown fields turns each addition into a break. Let it ignore them.

**Public state.** The same rules apply. Participants are not told the schema number of the state.

**Checkpoints.** These have a version, since the host that reads one is often newer than the one that wrote it. Raise `schema` when older versions could not read the new format, and give `read` a way to convert the old one:

```ts title="app.ts"
import { createClient } from "@connkit/sdk";

interface Saved {
  round: number;
  points: Record<string, number>;
}
interface Quiz {
  input: { answer: string };
  output: { points: number };
  checkpoint: Saved;
}

export const app = createClient<Quiz>({
  appId: "quiz",
  checkpoint: {
    schema: 2,
    read(data, schema): Saved {
      // Schema 1 had only the points.
      if (schema === 1) return { round: 1, points: data as Record<string, number> };
      if (schema === 2) return data as Saved;
      throw new Error(`Saved by a newer version: ${schema}`);
    },
  },
});
```

If `read` throws, or is missing and the numbers differ, `getCheckpoint()` rejects with `INCOMPATIBLE`. The checkpoint stays as it is, so an older or newer version of the host can still use it. Do not answer that with a silent restart. Ask the person.

**Another break.** To separate old and new versions completely, change the `appId`, for example to `quiz-2`. Codes of one do not lead to the other.

## The relay's file

A relay with `--data` brings an older file up to date when it starts. It cannot be used with an older relay after that, so copy the file first if you may want to go back.

## Next steps

- [Status](/docs/project/status/) says what has been tested and what has not.
- [Refusals and errors](/docs/concepts/refusals/) explains `retryable`.
- [Protocol overview](/docs/protocol/overview/) starts the description of the wire format.
