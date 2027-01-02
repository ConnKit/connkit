---
title: Errors
description: ConnKitError, where errors arrive, and every code with its meaning and what to do.
---

Everything the SDK reports is a `ConnKitError`. Decide by `code` and `retryable`, and show `message` to people.

```ts title="errors.ts"
import { ConnKitError } from "@connkit/sdk";

declare function show(text: string, retry?: () => void): void;

export function report(error: unknown, retry: () => void) {
  if (!(error instanceof ConnKitError)) throw error;
  show(error.message, error.retryable ? retry : undefined);
}
```

The exceptions are a `TypeError` from [`createClient`](/docs/reference/client/#createclientoptions) for invalid options, and errors of your own code. An error that one of your listeners throws appears as an uncaught error and does not stop the other listeners.

## ConnKitError

Extends `Error`.

| Property | Type | Meaning |
| --- | --- | --- |
| `code` | `ErrorCode` | One of the codes [below](#codes) |
| `message` | `string` | A sentence in English, or your [translation](#translate-messages) |
| `retryable` | `boolean` | Whether trying the same thing again later can work. The relay decides this with each refusal, so read it here and not from a list of codes of your own. |
| `event` | `string \| undefined` | The name of the event, if `send` threw or a validator refused a message |
| `cause` | `unknown` | The underlying error, if there is one, such as a failed `fetch` or what your `read` function threw |
| `name` | `"ConnKitError"` | |

`ErrorCode` is the union of all codes. A newer relay may send a code that your version of the SDK does not know. It arrives as `INTERNAL`, with the `retryable` that the relay stated.

For tests, you can make one yourself: `new ConnKitError("FULL")`.

## Where errors arrive

| Where | What | Afterwards |
| --- | --- | --- |
| A promise rejects | That call failed | The room stays usable, unless `onClose` is called too |
| `send`, `broadcast` throw | The message can never be sent: `INVALID_DATA` or `TOO_LARGE` | Nothing was sent |
| `onError` | The relay refused a message, or a message failed validation | The connection stays usable |
| `onClose` | The room is over for this device | Every later request rejects with the same code. `send` returns `DISCONNECTED`. |

A message that could not be sent for now is not an error: `send` [returns](/docs/reference/participant/#sendresult) `DISCONNECTED`, `PAUSED` or `BACKPRESSURE`. A lost connection is not an error either. `onConnection` reports it while the SDK reconnects.

Codes you can get in `onClose`: `CLOSED`, `EXPIRED`, `KICKED`, `REPLACED`, `STALE_HOST`, `INVALID_CREDENTIAL`, `LIMIT_REACHED`, and in case of a fault or an outdated app `INVALID_DATA`, `NOT_FOUND` and `VERSION_UNSUPPORTED`.

## Codes

### From the relay

| Code | Retryable | Meaning | What to do |
| --- | --- | --- | --- |
| `MALFORMED` | No | A value is not allowed, such as `maxPlayers` out of range, two equal choices, a vote for something that is not a choice, or a `mark` more than a minute ahead | Fix the call |
| `VERSION_UNSUPPORTED` | No | The relay speaks another version of the protocol | Update the app. In a browser, reload the page. |
| `UNKNOWN_OP` | No | The relay does not know this operation, because it is older than the SDK | Update the relay |
| `TOO_LARGE` | No | The data exceeds a [limit](/docs/self-hosting/limits/) | Send less, or split it |
| `FORBIDDEN` | No | Not allowed here, such as an answer to a question for another group. From a managed relay also a setting of the application. | Fix the call, or the settings |
| `NOT_FOUND` | No | No room has this code, or no participant or collection has this ID | Ask for the code again, or ignore someone who has left |
| `HOST_AWAY` | Yes | The host is reconnecting, restoring or handing over | Wait for `onHostChange`, then send the current input |
| `INVALID_CREDENTIAL` | No | A recovery or transfer code is wrong, used or expired, or this connection's secret is no longer valid | Check the code, or join again |
| `REPLACED` | No | The same seat was opened again elsewhere, such as in another tab | Show the message. Do not resume automatically, or the two take the seat from each other. |
| `MEMBER_AWAY` | Yes | The participant lost its connection while your message was on its way | Send the current state when `onPresence` says `online` |
| `HOST_ACTIVE` | Yes | A recovery code works only when the current host is gone | Try again after up to 30 s |
| `STALE_HOST` | No | Another device hosts this room now | Stop acting as the host |
| `CONFLICT` | No | The relay has another revision of this checkpoint or state than this host expected | Decide what is current, then save again. The next call reads the revision first. |
| `NOT_SAVED` | Yes | The relay could not store it, for example because its disk is full. Nothing has changed. | Try again. If it stays, look at the relay's output. |
| `ALREADY_SUBMITTED` | No | This participant has given all answers that the question allows | Show `question.submitted` |
| `COLLECTION_CLOSED` | No | The question takes no more answers | Show that it is over |
| `CODE_TAKEN` | No | Another room of this app has the code you asked for | Choose another, or let the relay choose |
| `LIMIT_REACHED` | No | A managed application has used up its allowance. `connkit serve` does not send this. | See [Managed service](/docs/managed-service/) |
| `STALE_CLOCK` | No | The relay's clock was reset between planning a `mark` and asking for it | Plan the time again from `clock.now()` |
| `EXPIRED` | No | The room waited too long for its host, the relay restarted without `--data` or after the room had ended, or the results of a collection have been deleted | Open or join a new room |
| `CLOSED` | No | The host closed the room, or the relay was stopped without `--data`. From `join`: the room was there, and is gone now. | Show that it is over |
| `KICKED` | No | The host removed this participant | Show that. Joining again as someone new is possible. |
| `FULL` | Yes | No space: seats, rooms, open collections, groups of a participant, or stored answers | Tell the person. Space may take long to become free. |
| `BUSY` | Yes | The relay has no connection left to give | Try again shortly. `join` does so by itself. |
| `RATE_LIMITED` | Yes | Too many messages, or too many bytes, at once. What was refused is dropped and not stored. | Send less often, or less. Send the latest value only. |
| `TOO_MANY_ROOMS` | Yes | Too many rooms were opened from this network on a managed relay. `connkit serve` does not send this. | End one, or try again in a few minutes |
| `INTERNAL` | Yes | Something went wrong on the relay, or it sent a code that this SDK does not know | Try again if `retryable` says so |

### From the SDK

| Code | Retryable | Meaning | What to do |
| --- | --- | --- | --- |
| `DISCONNECTED` | Yes | The connection was lost before the answer arrived, or you ended the room yourself | After `onConnection` says `online`, try again. A `checkpoint` or `setState` may have been saved or not. |
| `UNREACHABLE` | Yes | The relay did not answer in time, or something that is not a relay answered, such as a login page or a wrong `endpoint` | Check the network and the address |
| `INCOMPATIBLE` | No | The checkpoint has another `schema`, or your `read` function threw | Use a version of the app that can read it, or start over with `ready({ restart: true })` |
| `NOT_RESTORED` | No | `ready` was called before `getCheckpoint` returned anything | Restore first, or pass `restart: true` |
| `INVALID_DATA` | No | Data cannot be written as JSON, or failed your validator, or an answer makes no sense | Fix the data, or ignore the message |

## Translate messages

`Messages` maps codes to text. Codes you leave out keep the English default.

```ts title="german.ts"
import { createClient, type Messages } from "@connkit/sdk";

const messages: Messages = {
  NOT_FOUND: "Diesen Raum gibt es nicht.",
  FULL: "Der Raum ist voll.",
};
export const app = createClient({ appId: "quiz", messages });
```

## Related

- [Refusals](/docs/concepts/refusals/) explains what `retryable` promises and what the SDK retries by itself.
- [Troubleshooting](/docs/guides/troubleshooting/) starts from what you see.
