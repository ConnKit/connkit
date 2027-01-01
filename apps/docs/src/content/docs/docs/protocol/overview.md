---
title: Protocol overview
description: What ConnKit clients and relays say to each other, for people who write a client without the SDK.
---

These pages describe version 1 of the protocol between a client and a relay. You need them to write a client for a platform without the SDK, such as a game engine, a microcontroller or a native app, or to read what goes over the network while debugging. In a browser or in Node.js, use the [SDK](/docs/reference/client/). It speaks this protocol and handles reconnection for you.

The relay does not care what kind of program it talks to. A client needs HTTP, WebSocket, JSON and a clock that only moves forward, and every kind can be host or participant: a sensor can report to an app on a screen without a web page anywhere.

## Two parts

| Part | Carries | Used for |
| --- | --- | --- |
| [HTTP](/docs/protocol/http/) | One JSON request and one JSON answer | Creating a room, joining, coming back after a lost connection, taking over as host. Each gives the client a ticket. |
| [WebSocket](/docs/protocol/connection/) | One JSON object per text message, called a frame | Everything in the room. The first frame hands in the ticket. |

A ticket works once and for 30 seconds. It is the only way onto the socket, so codes and secrets never appear in a URL.

The smallest possible participant does this:

1. `POST /v1/apps/{app}/joins` with the room code.
2. Open the WebSocket at the `relayUrl` of the answer.
3. Send `{"v":1,"op":"hello","ticket":"…"}`.
4. Receive `welcome`, then send and receive `send` and `message` frames.

[Write a client](/docs/protocol/write-a-client/) has a complete one.

## Roles

A room has one host, whose member ID is always `host`, and participants with the IDs `p1`, `p2` and so on. An ID is never used again in the same room. The relay knows who sends a frame from the ticket of the connection. A client cannot state a sender, and a frame that tries is refused.

Participants send to the host only. The host sends to everyone, to a group or to one participant. Messages between participants do not exist in the protocol: the host passes them on if the application wants that.

## Versioning

Every frame carries `"v": 1`, and every HTTP path starts with `/v1`. A relay refuses any other number with `VERSION_UNSUPPORTED`.

Within version 1, additions are allowed and a client has to tolerate them:

- **Unknown operations** from the relay are ignored.
- **Unknown fields** are ignored, in both directions. The exceptions are the fields that only the relay may set, listed under [`send`](/docs/protocol/frames/#send).
- **Unknown error codes** are a general failure. Each refusal says in `retryable` whether trying again can help, so that a client can act on a code it has never seen.

Removing something or changing its meaning needs a new major version. There has been no public release yet, so until then version 1 itself can still change.

## Conventions

| Thing | Format |
| --- | --- |
| IDs, tickets, secrets, cursors | Strings of 1 to 128 characters. Treat them as opaque. |
| `requestId` | Chosen by the client. The answer repeats it. Any string of 1 to 128 characters that is not in use for another open request. |
| Relay time | Milliseconds as a number, with fractions, since an arbitrary start. Comparable only within one `clockEpoch`. Used for `at`, `receivedAt`, `deadline` and `closesAt`, unless noted. |
| Wall-clock time | Milliseconds since 1970. Only `savedAt` of a snapshot and `at` of a stored answer. |
| `data`, `prompt` | Any JSON value, including `null`. The relay passes it on without looking inside, except for the answer to a poll. |
| Sizes | UTF-8 bytes of the value as compact JSON, as `JSON.stringify` writes it |
| Room codes | 4 to 16 letters and digits. Case and surrounding spaces do not matter. |
| App IDs | 1 to 64 lower-case letters, digits and hyphens, without a hyphen at either end |

Frames are text. A binary frame is answered with `MALFORMED`.

## Fixtures

The repository has recorded exchanges in [`packages/protocol/fixtures`](https://github.com/ConnKit/connkit/tree/main/packages/protocol/fixtures). They are plain JSON, independent of any language, and normative: where a fixture covers a case, it is right and these pages are wrong.

| File | Covers |
| --- | --- |
| `client-frames.json` | Texts a client might send, and how a relay has to read or refuse each |
| `refusals.json` | Bodies of refused HTTP requests and what a client reads in them. Also the usual `retryable` of every code. |
| `room.json` | A room from creation to its end: messages, roles, leaving, kicking |
| `joins.json` | Joining with a `key`, and repeating the request |
| `recovery.json` | Lost connections, resuming, waiting for the host, time markers, grace periods |
| `adoption.json` | Groups, checkpoints, public state, recovery and transfer codes |
| `collections.json` | Polls and collections |

The last five are lists of steps. Each step has the time, the actor, the frame it sends and every frame that the relay sends to anyone because of it. Who is not listed receives nothing. Each file begins with a `description` that explains its fields.

Use `client-frames.json` to test a relay or a validator, and `refusals.json` to test a client. [`tests/conformance/fixtures.py`](https://github.com/ConnKit/connkit/blob/main/tests/conformance/fixtures.py) does both in Python without any dependency.

## The pages

- [HTTP](/docs/protocol/http/): every endpoint with its refusals.
- [Connection](/docs/protocol/connection/): from `hello` to the close code.
- [Frames](/docs/protocol/frames/): every operation with its fields, answer and errors.
- [Limits](/docs/protocol/limits/): sizes, rates and times.
- [Write a client](/docs/protocol/write-a-client/): a participant in plain JavaScript, and the rules for a good one.
