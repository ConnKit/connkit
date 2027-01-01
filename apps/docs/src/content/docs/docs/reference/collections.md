---
title: Collections
description: Poll and Box on the host, Question on a participant, with their settings, results, limits and errors.
---

A collection is a question that participants answer. The relay stores the answers and the host asks for them, so a full room does not flood the host's connection. The host's objects are `Poll`, where participants choose, and `Box`, where they write answers of their own. Participants get a `Question` for either.

```ts title="poll.ts"
import { createClient } from "@connkit/sdk";

const app = createClient({ appId: "show" });

// Host
const room = await app.host();
const poll = await room.createPoll({ prompt: "Which song next?", choices: ["A", "B"], durationMs: 60_000 });

// Participant
const participant = await app.join(room.code);
await participant.questions.find((question) => question.id === poll.id)!.submit("A");

// Host, later
const { counts, total } = await poll.close();
console.log(counts.A, total);
```

The [concept](/docs/concepts/collections/) explains when to use them instead of messages.

## PollSettings and BoxSettings

For [`room.createPoll(settings)`](/docs/reference/host-room/#roomcreatepollsettings) and [`room.createCollection(settings)`](/docs/reference/host-room/#roomcreatecollectionsettings):

| Setting | Type | Default | Meaning |
| --- | --- | --- | --- |
| `prompt` | JSON | Required | What participants need to show the question. Up to 4 KiB. |
| `durationMs` | `number` | Required | Until it closes by itself. A whole number from 1 to 86,400,000, which is 24 hours. |
| `target` | `"all" \| { group: string } \| { member: string }` | `"all"` | Who may answer. For a group, membership at the time of answering counts. |
| `choices` | `readonly string[]` | Required for a poll | 1 to 64 different texts of 1 to 64 bytes |
| `maxBytes` | `number` | 1024 | Box only. Size of one answer as JSON, 1 to 2048. |
| `maxPerMember` | `number` | 1 | Box only. Answers per participant, 1 to 100. |

| Rejects with | When |
| --- | --- |
| `MALFORMED` | A setting is out of its range, or two choices are equal |
| `TOO_LARGE` | The prompt is larger than 4 KiB |
| `FULL` | 8 collections are open in this room, or it has had 1,000 |

## Poll

One vote per participant, which cannot be changed. The host learns totals and not who chose what.

| Member | Type | Meaning |
| --- | --- | --- |
| `kind` | `"choice"` | Tells it from a `Box` |
| `choices` | `readonly string[]` | As created |
| `id`, `prompt`, `target` | | As created. `id` is for `room.collections.get`. |
| `closesAt` | `number` | [Relay time](/docs/reference/clock/) at which it closes by itself |
| `closed` | `boolean` | As of the last result that you asked for. It does not change by itself. |
| `expiresAt` | `number \| null` | Relay time at which the results are deleted, 30 minutes after closing. `null` until it is closed. |

`closesAt` and `expiresAt` belong to one [clock epoch](/docs/reference/clock/#clockstatus). After a restart of the relay, get the object again with `room.collections.get(id)`.

### poll.results()

```ts
results(): Promise<PollResults>
```

Asks the relay for the counts so far. Calls at the same time share one request. Nothing about votes is sent to the host otherwise, so call it at intervals to show progress.

| `PollResults` | Type | Meaning |
| --- | --- | --- |
| `counts` | `Record<string, number>` | Votes per choice, zeroes included |
| `total` | `number` | All votes |
| `final` | `boolean` | The poll is closed, so these will not change |

### poll.close()

```ts
close(): Promise<PollResults>
```

Ends voting. Every vote that was confirmed to a participant is in the results, and no other can follow. Closing twice is harmless.

Both reject with `EXPIRED` once the results have been deleted.

## Box

Free answers, each any JSON value. A box has the same `id`, `prompt`, `target`, `closesAt`, `closed` and `expiresAt` as a [poll](#poll). Its `kind` is `"payload"`.

### box.count()

```ts
count(): Promise<number>
```

How many answers there are now.

### box.read(options?)

```ts
read(options?: { after?: string; until?: string; limit?: number }): Promise<AnswerPage>
```

One page of answers, oldest first. Reading deletes nothing.

| Option | Default | Meaning |
| --- | --- | --- |
| `after` | The start | Continue behind this cursor, the `next` of an earlier page |
| `until` | What exists now | Stop at this cursor, a `highWater` or the `cursor` of `close` |
| `limit` | 50 | Answers per page, 1 to 100. A page also ends at about 64 KiB. |

| `AnswerPage` | Type | Meaning |
| --- | --- | --- |
| `items` | `readonly Answer[]` | May be empty |
| `next` | `string` | Pass it as `after` to continue |
| `highWater` | `string` | Pass it as `until` to finish with what existed when this page of answers was read |
| `hasMore` | `boolean` | There is more before `until` |

| `Answer` | Type | Meaning |
| --- | --- | --- |
| `id` | `string` | Unique in the collection. Save by it, so that reading a page twice does no harm. |
| `memberId` | `string` | The participant's ID. They may have left. Reply with `room.sendTo`. |
| `data` | `unknown` | What they wrote |
| `at` | `number` | When the relay stored it, in wall-clock milliseconds |

Rejects with `MALFORMED` if `limit` is out of range or a cursor belongs to another collection, and with `EXPIRED` once the answers have been deleted.

:::caution
Answers are written by participants and are not validated for you. Check `data`, and never insert it as HTML.
:::

### box.pages(options?)

```ts
pages(options?: { after?: string; limit?: number }): AsyncGenerator<AnswerPage>
```

Every page behind a cursor, up to what exists when you start. So it ends even while more answers arrive. Pages without answers are left out.

```ts title="box.ts"
import { createClient } from "@connkit/sdk";

declare function show(text: string): void;
const room = await createClient({ appId: "show" }).host();
const box = await room.createCollection({ prompt: "Ideas?", durationMs: 60_000, maxPerMember: 3 });

let after: string | undefined;
export async function showNew() {
  for await (const page of box.pages(after === undefined ? {} : { after })) {
    for (const { data } of page.items) if (typeof data === "string") show(data);
    after = page.next; // Next time, continue from here.
  }
}
```

### box.close()

```ts
close(): Promise<{ total: number; cursor: string }>
```

Accepts no more answers. Read up to `cursor` to have them all, within 30 minutes.

## Question

A collection on a participant's device, from [`participant.onCollection`](/docs/reference/participant/#participantoncollectionlistener) or `participant.questions`. The same object is updated as long as the question is open.

| Member | Type | Meaning |
| --- | --- | --- |
| `id` | `string` | Equal to the host's `poll.id` or `box.id` |
| `kind` | `"choice" \| "payload"` | A poll or a box |
| `prompt` | JSON | From the host |
| `choices` | `readonly string[]` | Empty for a box |
| `closesAt` | `number` | Relay time. Show the time left with `closesAt - participant.clock.now()`. |
| `open` | `boolean` | Whether this participant may still answer, as far as this device knows |
| `submitted` | `readonly { id: string; choice?: string }[]` | Receipts of answers that the relay has stored, also from before a reload. For a poll with the `choice`. The data of other answers is not included. |
| `remaining` | `number` | Answers this participant may still give. 0 if it is closed. |

### question.submit(data)

```ts
submit(data: Json): Promise<{ id: string; choice?: string }>
```

Gives one answer: for a poll one of its `choices`, for a box any JSON. Resolves with a receipt once the relay has stored it, and then it counts.

If the connection is lost in between, the SDK sends it again when it is back, and it still counts once. It works while the host is away. Calling `submit` again is another answer, not a repeat, so disable your button until it settles.

| Rejects with | When |
| --- | --- |
| `COLLECTION_CLOSED` | It has closed |
| `ALREADY_SUBMITTED` | This participant has no answers left |
| `FORBIDDEN` | It is meant for another group or participant |
| `MALFORMED` | Not one of the choices |
| `TOO_LARGE` | Larger than `maxBytes` |
| `FULL` | The room has 16 MiB of answers |
| `EXPIRED` | Its results have been deleted already |
| `NOT_SAVED`, `RATE_LIMITED` | The relay did not take it. Try again. |
| `UNREACHABLE` | No answer within 10 s. It may have been stored or not. For a poll, trying again is safe: `ALREADY_SUBMITTED` then means that it was. |

```ts title="answer.ts"
import { ConnKitError, type Question } from "@connkit/sdk";

declare function status(text: string): void;

export function buttons(question: Question): HTMLButtonElement[] {
  const all = question.choices.map((choice) => {
    const button = document.createElement("button");
    button.textContent = choice;
    button.disabled = question.remaining === 0;
    button.onclick = async () => {
      for (const other of all) other.disabled = true;
      try {
        await question.submit(choice);
        status(`You chose ${choice}`);
      } catch (error) {
        if (!(error instanceof ConnKitError)) throw error;
        status(error.message);
        if (error.retryable) for (const other of all) other.disabled = false;
      }
    };
    return button;
  });
  return all;
}
```

## Related

- [Polls and answers](/docs/guides/polls-and-answers/) builds both sides.
- [Limits](/docs/self-hosting/limits/) lists what a relay stores.
