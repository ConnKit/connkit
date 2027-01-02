---
title: Limits
description: Every limit of a connkit serve relay, and what happens beyond it.
---

These limits hold for `connkit serve`. Whoever exceeds one is refused or disconnected, so that one device cannot exhaust the relay's memory. These are the defaults, and you can [change them](#change-a-limit). The limits of the protocol, such as the size of a message, hold on [every relay](/docs/protocol/limits/) and are fixed.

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
| Bytes that a participant sends | 64 KiB per second, bursts of 512 KiB | The same. Far beyond it, the relay [reads more slowly](#too-much-data). |
| Bytes that a host sends | 1 MiB per second, bursts of 4 MiB | The same |
| Bytes that a host causes to be delivered in one room | 8 MiB per second, bursts of 16 MiB | The message is dropped, or the `setState` rejected, with `RATE_LIMITED` |
| Data of one event, as JSON | 16 KiB | `send` throws `TOO_LARGE` |
| Event name | 64 bytes | `send` throws `TOO_LARGE` |
| Public state | 32 KiB | `setState` rejects with `TOO_LARGE` |
| Checkpoint | 256 KiB | `checkpoint` rejects with `TOO_LARGE` |
| Whole frame from a participant, from a host | 17 KiB, 260 KiB | The relay closes the connection. The SDK refuses such a message before it is sent. |
| Body of an HTTP request to the relay | 4 KiB | Refused with `TOO_LARGE`. The SDK's requests are smaller. |
| Waiting `mark` calls | 16 | Rejected with `RATE_LIMITED` |

Everything a device sends counts as a message, also pings of the SDK, about one every two seconds, and answers to questions. Leaving and closing a room are always accepted.

For the bytes delivered, each recipient counts. A message of 1 KiB to 100 participants is 100 KiB. For the bytes sent, it counts once, with everything around your data. Pings are not refused for their size.

### Too much data

The limits on bytes sent leave room for what apps do. A host can save 15 checkpoints of 256 KiB in a row, and then one every quarter of a second. Or it can publish a state of 32 KiB 30 times per second. A participant can send 30 messages of 16 KiB in a row, such as a photo in parts, and then four per second. Reconnecting does not refill an allowance.

What goes beyond a limit is refused, and so neither stored nor passed on. The app is told with `RATE_LIMITED`. But a refused message has used the network already. So the relay also counts every byte that arrives on a connection, and stops reading from it for a while when they come at more than four times the rate. The sender then has to wait:

- Nothing is disconnected, and no message is lost because of the pause.
- In the SDK, `send` starts to return `BACKPRESSURE`. Everything from this device arrives late, also a `leave`, until it sends less.
- A refused message counts 512 bytes on top of its size, since answering it takes work too.

This holds for one place in a room. One computer can take many places, and open many rooms, each with an allowance of its own. With the defaults, 64 hosts and 448 participants who all ignore the refusals could make the relay read about 370 MiB per second, of which it would accept 92 MiB. Whoever opens one connection after the other can also fill the operating system's buffers each time, which are often several hundred KiB. Only a limit per address in front of the relay helps against that.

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

## Change a limit

Name it with `--limit`, as often as you need:

```sh
connkit serve dist --limit rooms=100 --limit hostByteRate.perSecond=2MiB --limit hostGraceMs=3600000
```

Values are whole numbers. Names that end in `Ms` are in milliseconds, up to 2,147,483,647, which is about 24 days. Sizes are in bytes, or end in `KiB` or `MiB`, and go up to 1 GiB, or 64 GiB for `queues.totalBytes`. The others go up to 1,000,000. If a name occurs twice, the last value counts. The command does not start with a name or a value that is not allowed, and says what is.

| Name | Default | Lowest | Meaning |
| --- | --- | --- | --- |
| `rooms` | 64 | 1 | Rooms on this relay |
| `players.default` | 100 | 1 | Participants in a room, if its host does not say |
| `players.max` | 250 | 1 | Most that a host may ask for |
| `connections` | 1024 | 1 | TCP connections of any kind |
| `sockets` | 512 | 1 | WebSockets among them |
| `strangers` | 128 | 1 | WebSockets that have not said who they are |
| `helloMs` | 5000 | 1000 | Time they have for that |
| `ticketMs` | 30000 | 1000 | Life of an unused ticket |
| `heartbeatMs` | 10000 | 1000 | Time between checks of a connection |
| `silenceMs` | 30000 | 2000 | Silence after which it is dropped |
| `participantGraceMs` | 90000 | 1000 | How long a seat waits for its participant |
| `hostGraceMs` | 900000 | 1000 | How long a room waits for its host |
| `restoreMs` | 120000 | 1000 | Time a returning host has to get ready |
| `transferMs` | 300000 | 1000 | Life of a transfer code |
| `participantRate.perSecond` | 20 | 1 | Messages one participant may send |
| `participantRate.burst` | 40 | 10 | The same at once |
| `participantByteRate.perSecond` | 64KiB | 8KiB | Bytes one participant may send |
| `participantByteRate.burst` | 512KiB | 17KiB | The same at once |
| `hostRate.perSecond` | 200 | 1 | Messages one host may send |
| `hostRate.burst` | 400 | 10 | The same at once |
| `hostByteRate.perSecond` | 1MiB | 64KiB | Bytes one host may send |
| `hostByteRate.burst` | 4MiB | 260KiB | The same at once |
| `egressRate.perSecond` | 8MiB | 64KiB | Bytes delivered in a room for its host, for each recipient |
| `egressRate.burst` | 16MiB | 64KiB | The same at once |
| `collections.open` | 8 | 1 | Open polls and boxes in a room |
| `collections.total` | 1000 | 1 | Polls and boxes in the life of a room |
| `collections.bytes` | 16MiB | 4KiB | Stored answers of a room |
| `collections.retentionMs` | 1800000 | 1000 | How long results stay after closing |
| `collections.pageBytes` | 64KiB | 4KiB | Answers in one page |
| `holdMs` | 5000 | 1000 | How long an answer may wait to be stored |
| `queues.socketBytes` | 512KiB | 260KiB | Undelivered bytes for one device |
| `queues.ageMs` | 2000 | 500 | How long they may wait |
| `queues.totalBytes` | 64MiB | 260KiB | Undelivered bytes for all devices |

Some belong together. `players.default` may not be above `players.max`, `heartbeatMs` not above `silenceMs`, `sockets` not above `connections`, and `queues.socketBytes` not above `queues.totalBytes`.

`perSecond` is what a sender may use all the time, and `burst` what it may use at once after a quiet time.

:::caution
Higher values take away what protects the relay and everyone on it:

- **Rates and bursts of bytes** decide how much of your network and drive one sender can use. With `--data`, everything accepted for a checkpoint or state is written, and the relay does nothing else meanwhile.
- **Message rates** decide how much of the processor one sender can use. A host also gets everything that all participants send.
- **`queues`, `collections.bytes`, `rooms` and `players.max`** decide how much memory can be used. Multiply them: each room may keep its `collections.bytes`.
- **Times** keep seats and rooms of people who are gone, with their data.
- **`sockets` and `connections`** also depend on how many files the operating system lets one process open.

Lower values can refuse an app that works with the defaults. Test yours with them.
:::

These cannot be changed: the [sizes of the protocol](/docs/protocol/limits/#sizes), which the SDK checks as well, such as those of a message, a state and a checkpoint, the 16 groups of a participant, 16 waiting `mark` calls, and 4 KiB for an HTTP request.

If you start the relay from your own code, pass the same names in `limits`. There, `queues`, `sockets` and `connections` are options beside `limits`.

## Do not expose it to the internet

Nothing limits how many rooms or seats one address may take. A single visitor could open all 64 rooms, or take every seat of a room whose code they know. There are no accounts and no access keys: anyone who reaches the relay can open a room. Keep it on a network you trust.

For participants outside of your network, see the [managed service](/docs/managed-service/).

## Related

- [Errors](/docs/reference/errors/) lists what each code means for your app.
- [Security](/docs/guides/security/) covers what your own apps should check.
