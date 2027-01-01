---
title: Limits
description: Every limit of a connkit serve relay, and what happens beyond it.
---

These limits hold for `connkit serve`. Whoever exceeds one is refused or disconnected, so that one device cannot exhaust the relay's memory. No option changes them. The limits of the protocol, such as the size of a message, hold on [every relay](/docs/protocol/limits/).

:::caution
The numbers are starting points. They have not been load tested. Before a large event, try it with as many devices as you expect, and watch [`--stats`](/docs/self-hosting/cli/#statistics).
:::

## Rooms and connections

| Limit | Value | Beyond it |
| --- | --- | --- |
| Rooms on one relay | 64 | `app.host()` rejects with `FULL` |
| Participants in one room | 100, or what the host asks for with `maxPlayers`, up to 250 | `app.join()` rejects with `FULL`. A higher `maxPlayers` rejects with `MALFORMED`. |
| WebSockets, including promised ones | 512 | `app.host()` rejects with `BUSY`. `app.join()` tries for 30 s, then does too. Devices that come back are still let in as long as sockets are free. |
| WebSockets that have not identified themselves | 128 | The connection is closed, and the SDK tries again |
| TCP connections of any kind | 1,024 | Closed at once |
| Time for a new connection to identify itself | 5 s | Closed |
| Life of an unused ticket, between the request and the connection | 30 s | The seat is free again. A room whose host never connects is removed. |

Each connected device or tab has one WebSocket. 64 rooms of 100 participants are therefore not possible at the same time: the 512 sockets run out first.

## Absence

| Limit | Value | Beyond it |
| --- | --- | --- |
| Silence on a connection | 30 s | The relay drops it, and the participant or host counts as disconnected |
| Seat of a disconnected participant | 90 s, not counted while the host is away | The seat is free, and `room.onLeave` is called |
| Room without an active host | 15 min | The room ends with `EXPIRED` |
| Time for a returning or new host to call `ready` | 2 min | Another device may take over with the recovery code. The host may still call `ready`. |
| Unused code from `room.transfer()` | 5 min | The code no longer works |

## Messages

| Limit | Value | Beyond it |
| --- | --- | --- |
| Messages from a participant | 20 per second, bursts of 40 | Dropped. `onError` gets `RATE_LIMITED`, or the request rejects with it. |
| Messages from a host | 200 per second, bursts of 400 | The same |
| Bytes that a host causes to be delivered in one room | 8 MiB per second, bursts of 16 MiB | The message is dropped, or the `setState` rejected, with `RATE_LIMITED` |
| Data of one event, as JSON | 16 KiB | `send` throws `TOO_LARGE` |
| Event name | 64 bytes | `send` throws `TOO_LARGE` |
| Public state | 32 KiB | `setState` rejects with `TOO_LARGE` |
| Checkpoint | 256 KiB | `checkpoint` rejects with `TOO_LARGE` |
| Whole frame from a participant, from a host | 17 KiB, 260 KiB | The relay closes the connection. The SDK refuses such a message before it is sent. |
| Body of an HTTP request to the relay | 4 KiB | Refused with `TOO_LARGE`. The SDK's requests are smaller. |
| Waiting `mark` calls | 16 | Rejected with `RATE_LIMITED` |

Everything a device sends counts as a message, also pings of the SDK, about one every two seconds, and answers to questions. Leaving and closing a room are always accepted.

For the bytes, each recipient counts. A message of 1 KiB to 100 participants is 100 KiB.

## Devices that cannot keep up

| Limit | Value | Beyond it |
| --- | --- | --- |
| Undelivered data for one device | 512 KiB, or 2 s of waiting | The relay drops the connection |
| Undelivered data for all devices | 64 MiB | The relay drops the connection it was about to write to |

The device then reconnects and gets the current public state. It never receives an outdated backlog. Messages in between are lost to it.

## Groups, polls and boxes

| Limit | Value | Beyond it |
| --- | --- | --- |
| Groups of one participant | 16 | `addToGroup` rejects with `FULL` |
| Group name | 64 bytes | Rejected with `MALFORMED` |
| Open polls and boxes in one room | 8 | `createPoll` and `createCollection` reject with `FULL` |
| Polls and boxes in the life of one room | 1,000 | The same |
| Time that one may be open | 24 hours | Rejected with `MALFORMED` |
| Prompt | 4 KiB | Rejected with `TOO_LARGE` |
| Choices of a poll | 64, of 64 bytes each | Rejected with `MALFORMED` |
| One answer in a box | `maxBytes`, up to 2 KiB | `submit` rejects with `TOO_LARGE` |
| Answers of one participant in a box | `maxPerMember`, up to 100 | `submit` rejects with `ALREADY_SUBMITTED` |
| Stored answers of one room | 16 MiB, each counted with 128 bytes on top | `submit` rejects with `FULL` until earlier ones are deleted |
| One page of answers | 100 answers or about 64 KiB | The page of answers ends, and `hasMore` is true. A higher `limit` rejects with `MALFORMED`. |
| Results after closing | 30 min | Deleted. Requests reject with `EXPIRED`. |

## Do not expose it to the internet

Nothing limits how many rooms or seats one address may take. A single visitor could open all 64 rooms, or take every seat of a room whose code they know. There are no accounts and no access keys: anyone who reaches the relay can open a room. Keep it on a network you trust.

For participants outside of your network, see the [managed service](/docs/managed-service/).

## Related

- [Errors](/docs/reference/errors/) lists what each code means for your app.
- [Security](/docs/guides/security/) covers what your own apps should check.
