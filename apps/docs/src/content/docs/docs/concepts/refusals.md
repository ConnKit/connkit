---
title: Refusals and errors
description: How ConnKit tells that something failed, whether trying again can help, and what the SDK already tries for you.
---

Every failure in ConnKit has a code and says whether trying the same thing again can work. The SDK uses that to decide when to go on by itself. Your app uses it to decide what to do next, or what to offer a person.

## The shape of an error

Promises reject with a `ConnKitError`. Listeners such as `onClose` and `onError` get one too.

| Member | Meaning |
| --- | --- |
| `code` | One of a fixed list, such as `NOT_FOUND`. Use this in your code. |
| `retryable` | Whether the same request, unchanged, can succeed later |
| `message` | A sentence for a person, in English |
| `event` | The event name, if the error is about a message |

```ts title="join.ts"
import { ConnKitError, createClient } from "@connkit/sdk";

const app = createClient({ appId: "parking" });
declare function show(text: string, button?: { label: string; run: () => void }): void;

export async function enter(code: string): Promise<void> {
  show("Connecting…"); // Can take up to 30 s.
  try {
    const player = (await app.resume(code)) ?? (await app.join(code));
    show(`You are ${player.id}`);
  } catch (error) {
    if (!(error instanceof ConnKitError)) throw error;
    show(error.message, error.retryable ? { label: "Try again", run: () => void enter(code) } : undefined);
  }
}
```

To translate messages, pass `messages` to `createClient`. Codes that you leave out stay in English:

```ts
const app = createClient({ appId: "parking", messages: { NOT_FOUND: "Diesen Raum gibt es nicht.", FULL: "Der Raum ist voll." } });
```

[Errors](/docs/reference/errors/) lists all codes.

## retryable decides

Look at `retryable` before you look at the code.

- **`true`** means that nothing is wrong with the request. The relay restarts, the host is away, a room is full. Offer to try again.
- **`false`** means that it will fail each time. The code is wrong, the room is over, the message is too large. Ask for something else, or stop.

Each code has a usual value, but the relay says it with every refusal, and its word counts. `EXPIRED` is normally final. A relay that is about to receive the room from another process can send it as retryable, and the SDK then goes on trying.

Codes that end the matter for a room:

| Code | What to show |
| --- | --- |
| `CLOSED` | The room has ended. From `join()` it means that the code was right, unlike `NOT_FOUND`. |
| `EXPIRED` | The room is over, because the host was away for too long or the relay was restarted. Also if the host ended it and the relay does not remember that any more. |
| `KICKED` | The host has removed you. Do not join again by yourself. |
| `REPLACED` | The room is open somewhere else, such as in another tab. |
| `STALE_HOST` | Another device is the host now. Do not open a new room by yourself. |
| `INVALID_CREDENTIAL` | In `onClose`: the seat is gone, for instance after more than 90 seconds away. Offer to join again. From `adopt()`: the code is wrong. |
| `VERSION_UNSUPPORTED` | This app is out of date. In a browser, offer to reload the page. |
| `LIMIT_REACHED` | The app's allowance on the managed service is used up. Only its owner can help. |

## Where errors arrive

| Where | What it is about | Is the room still usable? |
| --- | --- | --- |
| A promise that rejects, such as `join()` or `checkpoint()` | That one call | Yes, unless the call was to enter it |
| `onError` | One message that was refused, or that did not pass validation | Yes |
| `onClose` | The room is over for this device | No |
| `onConnection` with `reconnecting` | No error. The SDK is working on it. | Yes, in a moment |

An error about one message never ends the connection, whatever its `retryable` says.

## HTTP and WebSocket

Refusals reach the SDK in two ways, and it makes `ConnKitError` of both. This matters if you look at the network traffic or [write a client](/docs/protocol/write-a-client/):

| | Over HTTP | Over the WebSocket |
| --- | --- | --- |
| When | Creating, joining, resuming, adopting | After the socket is open |
| Form | Body `{"code": "FULL", "retryable": true}` | Frame `{"v": 1, "op": "error", "code": "…", "retryable": …}` |
| Status | The HTTP status fits the code, but the SDK does not look at it beyond success or not | If the relay ends the connection: close code 4000 with the error code as the reason |
| `INVALID_CREDENTIAL` | The secret is wrong. Final. | Before the welcome: the ticket is too old. The SDK gets another one. |

An answer that is not from a relay, such as the HTML of a proxy with status 502, says nothing about your request. The SDK treats it like a relay that it cannot reach: `UNREACHABLE`, which is retryable.

## FULL and BUSY

Both mean that there is no space, and both are retryable, but only one is worth waiting for:

| Code | What is full | How long it lasts | `join()` |
| --- | --- | --- | --- |
| `FULL` | The room | Until somebody leaves. Nobody knows when. | Rejects at once |
| `BUSY` | The relay's connections, including those it has just promised to others | Often seconds | Keeps trying for up to 30 seconds |

`FULL` also comes from `app.host()` if the relay has no space for another room, from `addToGroup` if the participant is in 16 groups already, and from collections if one of their [limits](/docs/concepts/collections/#limits) is reached.

## Codes your version does not know

A newer relay can have codes that your SDK has never heard of. You then get `INTERNAL`, with the `retryable` that the relay sent. After an HTTP refusal, `error.cause` names the unknown code. So handle the codes you care about, and let `retryable` and `message` cover the rest.

## What the SDK tries by itself

| Call | Repeats on | Limit | Otherwise |
| --- | --- | --- | --- |
| `join()` | Anything retryable except `FULL`: unreachable, `HOST_AWAY`, `BUSY`, `RATE_LIMITED`, `INTERNAL` | 30 seconds | Rejects with the last reason |
| `host()`, `adopt()` | Unreachable and `INTERNAL` | 3 attempts | Rejects. Others, such as `HOST_ACTIVE` or `CODE_TAKEN`, come at once. |
| `resume()`, `resumeHost()` | Only a ticket that was overtaken | 3 attempts | Returns `undefined` if the room or seat is gone. Otherwise it rejects. |
| A running app that lost its connection | Anything retryable | None, while the app runs | `onClose` with the reason |
| `close()`, `leave()` | Anything retryable | 60 seconds | Nothing. They return at once. |

An attempt at a silent relay takes 10 seconds before it counts as failed, so `host()` can take half a minute or longer. Show that something is happening.

`host()`, `join()` and `adopt()` carry a secret with which the relay recognizes a repeat, so none of these attempts can create a second room or take a second seat. See [Identity and secrets](/docs/concepts/identity/#create-and-join-keys).

Where a person is present, do not add a loop of your own around these calls. Show a button. A program without a screen has nobody to press it, so there you do need a loop. If you repeat automatically, there or for example with `HOST_ACTIVE` while the old host's connection times out, repeat only what is `retryable`, and wait a few seconds between attempts.

## What to show a person

- While the SDK tries: "Connecting…" or "Reconnecting…", not an error.
- If `retryable` is true: the message and a button.
- If it is false: the message and a way on, such as the field for the code.
- For `onError` on a participant, usually nothing. `RATE_LIMITED` and `INVALID_DATA` are for you, so log them.

## Next steps

- [Errors](/docs/reference/errors/) lists every code with its usual `retryable`.
- [Troubleshooting](/docs/guides/troubleshooting/) starts from what you see.
- [Reconnection](/docs/concepts/reconnection/) explains what happens after a lost connection.
