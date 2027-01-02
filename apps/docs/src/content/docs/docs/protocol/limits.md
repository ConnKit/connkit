---
title: Protocol limits
description: Sizes, rates and times that a relay enforces, and what happens beyond them.
---

The sizes on this page belong to version 1 of the protocol and hold for every relay. The [rates](#rates), [amounts](#amounts) and [times](#times) are what the relay in the repository uses. Another relay, such as the [managed service](/docs/managed-service/), may set them differently, so do not build them into a client. Follow the refusals instead.

[Limits of your own relay](/docs/self-hosting/limits/) looks at the same numbers from the side of the person who runs it.

## Sizes

These are in `LIMITS` of `packages/protocol/src/frames.ts`. Bytes are UTF-8 bytes of compact JSON, unless noted.

| Name | Value | Applies to | Beyond it |
| --- | --- | --- | --- |
| `eventNameBytes` | 64 bytes | `event` of `send`, without the quotes | `TOO_LARGE` |
| `eventBytes` | 16 KiB (16,384) | `data` of `send` | `TOO_LARGE` |
| `frameBytes` | 17 KiB (17,408) | A whole frame on `/v1/relay` | Close code 1009, without an `error` frame |
| `hostFrameBytes` | 260 KiB (266,240) | A whole frame on `/v1/relay/host` | Close code 1009, without an `error` frame |
| `idChars` | 128 characters | `requestId`, `ticket`, `member`, `collection`, `key`, `submission`, cursors and other IDs | `MALFORMED` |
| `checkpointBytes` | 256 KiB (262,144) | `data` of `checkpoint` | `TOO_LARGE` |
| `stateBytes` | 32 KiB (32,768) | `data` of `state` | `TOO_LARGE` |
| `groupNameBytes` | 64 bytes | Name of a group | `MALFORMED` |
| `prompt` | 4 KiB (4,096) | `prompt` of a collection | `TOO_LARGE` |
| `choices` | 64 | Number of choices in a poll | `MALFORMED` |
| `choiceBytes` | 64 bytes | Each choice, without the quotes | `MALFORMED` |
| `payloadBytes` | 2 KiB (2,048) | One answer, and the largest `maxBytes` | `TOO_LARGE` for an answer, `MALFORMED` for `maxBytes` |
| `perMember` | 100 | The largest `maxPerMember` | `MALFORMED` |
| `collectionMs` | 86,400,000 (24 hours) | `durationMs` of a collection | `MALFORMED` |
| `page` | 100 | `limit` of `collection.read` | `MALFORMED` |

A frame that is too large loses you the connection, because the relay does not read it. If you sent the same frame again after every reconnect, you would never stay connected. So check sizes before sending.

These apply to HTTP:

| What | Limit | Beyond it |
| --- | --- | --- |
| Body of a request | 4,096 bytes | 413, `TOO_LARGE` |
| `key`, `claim` | 32 to 128 characters | 400, `MALFORMED` |
| Room code | 4 to 16 letters and digits | `MALFORMED` when creating, `NOT_FOUND` otherwise |

## Rates

Each is a bucket: it holds the burst and refills at the rate.

| Who | Rate | Burst | Beyond it |
| --- | --- | --- | --- |
| A participant | 20 frames per second | 40 | `RATE_LIMITED`, and the frame is ignored |
| A host | 200 frames per second | 400 | The same |
| A participant | 64 KiB per second, whole frames | 512 KiB | `RATE_LIMITED`, and the frame is ignored |
| A host | 1 MiB per second, whole frames | 4 MiB | The same |
| A room | 8 MiB per second from the host to participants | 16 MiB | `RATE_LIMITED`. Nobody gets the message, and the state is not stored. |

- Every frame counts, also `ping` and those that are refused. Only the participant's `leave` and the host's `close` are exempt. For bytes, `ping` is too.
- A refused frame does not use up the allowance for bytes.
- If bytes arrive at more than four times the rate, the relay stops reading from the connection for a while. Your writes then wait, and so does everything behind them, also a `ping` or `leave`. Watch how much your socket has buffered, and send less. Everything on the connection counts here, also WebSocket pings, which count 512 bytes more than they have. So does each refused frame.
- Reconnecting does not refill a bucket.
- The bytes of a room count once per recipient. A message of 1 KiB to 100 participants uses 100 KiB. Messages and public state count, other frames do not.

A slider or a joystick can produce 60 events per second or more. Send at most 15 times per second or so, always the latest value.

## Amounts

| What | Limit | Beyond it |
| --- | --- | --- |
| Participants in a room | 100, or `maxPlayers` up to 250 | `FULL` when joining |
| Groups of one participant | 16 | `FULL` |
| Waiting `mark` requests | 16 | `RATE_LIMITED` |
| Open collections of a room | 8 | `FULL` |
| Collections in the life of a room | 1,000 | `FULL` |
| Stored answers of a room | 16 MiB, each counted with 128 bytes on top | `FULL` |
| One `page` of answers | 64 KiB, but at least one answer | Fewer items, `hasMore` is `true` |
| Unread data for one connection | 512 KiB, or 2 seconds of waiting | The connection is cut, without a close frame |

The last one affects a client that reads too slowly. It never gets a part of the messages without noticing: it is disconnected and resumes.

## Times

| What | Time | Afterwards |
| --- | --- | --- |
| A ticket | 30 seconds | `INVALID_CREDENTIAL`. A seat or room that was never used is released. |
| From opening the socket to `hello` | 5 seconds | `INVALID_CREDENTIAL`, close code 4000 |
| Silence of a connection | 30 seconds | The connection is cut. The seat waits. |
| A participant without connection | 90 seconds, while the room is active | The seat is released |
| A room without a ready host | 15 minutes | The room ends with `EXPIRED` |
| A connected host in `restoring` | 2 minutes | The room is `suspended`, so that a recovery code works. The host can still send `ready`. |
| A transfer code | 5 minutes | `INVALID_CREDENTIAL` |
| How far ahead a `mark` may be | 60 seconds | `MALFORMED` |
| Results of a closed collection | 30 minutes | Deleted, then `EXPIRED` |
