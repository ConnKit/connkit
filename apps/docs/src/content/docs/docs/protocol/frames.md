---
title: Frames
description: Every operation of clients and relays, with its fields, its answer and its errors.
---

A frame is one JSON object in one WebSocket text message. All of them have `v`, which is `1`, and `op`, the operation. This page lists every `op`. [Connection](/docs/protocol/connection/) explains how they work together.

## Overview

| Client sends | Who | Relay answers |
| --- | --- | --- |
| [`hello`](#hello) | Both | `welcome` |
| [`ping`](#ping) | Both | `pong` |
| [`send`](#send) | Both | Nothing, unless it fails |
| [`leave`](#leave) | Participant | `ack` |
| [`close`](#close) | Host | `ack` |
| [`kick`](#kick) | Host | `ack` |
| [`group`](#group) | Host | `ack` |
| [`ready`](#ready) | Host | `ack` |
| [`checkpoint`, `state`](#checkpoint-and-state) | Host | `ack` with `revision` |
| [`load`](#load) | Host | `snapshot` |
| [`recovery`](#recovery) | Host | `credential` or `ack` |
| [`transfer`](#transfer) | Host | `credential` |
| [`mark`](#mark) | Host | `marked`, once the time has come |
| [`timing`](#timing) | Host | `timing` |
| [`collection.create`, `collection.get`, `collection.close`](#collections) | Host | `collection` |
| [`collection.list`](#collectionlist) | Host | `collections` |
| [`collection.read`](#collectionread) | Host | `page` |
| [`collection.submit`](#collectionsubmit) | Participant | `receipt` |

The relay sends these without being asked:

| Relay sends | To | When |
| --- | --- | --- |
| [`message`](#message) | Both | Somebody sent something to you |
| [`presence`](#presence) | Host | A participant came, went or lost its connection |
| [`hostStatus`](#hoststatus) | Participants | The room stopped or went on |
| [`state`](#checkpoint-and-state) | Participants | The public state changed |
| [`collection.opened`, `collection.closed`, `collection.revoked`](#what-participants-hear) | Mostly participants | A question appeared or went away |
| [`error`](#error) | Both | Something was refused, or the connection is about to be closed |

### Requests

Every operation except `hello`, `ping` and `send` needs a `requestId`. Its answer, or an `error`, has the same one. Answers come in the order of the requests, except for `marked`, which waits for its time.

If the connection is lost before the answer, the request may have been carried out or not. Most can be repeated safely. Each entry below says what a repetition does where that matters.

### Errors of every operation

| Code | When |
| --- | --- |
| `MALFORMED` | Not JSON, binary, without `op`, or with a missing or wrong field |
| `VERSION_UNSUPPORTED` | `v` is missing or not `1` |
| `UNKNOWN_OP` | No such operation |
| `FORBIDDEN` | Your role may not do this |
| `RATE_LIMITED` | Over one of the [rates](/docs/protocol/limits/#rates), of frames or of bytes. The frame was ignored. |
| `NOT_SAVED` | The relay could not store the change, so it did not happen. Try again. Only for what has to be stored: groups, kicking, snapshots, recovery codes and collections. |

The tables below name only further ones.

## Entering and staying

### hello

```json
{"v":1,"op":"hello","ticket":"x6HFbyUUC0C0VEEFZuHjiTPFfldopJBiqn0mfdmvMoE"}
```

Must be the first frame. A second one on the same connection gets `FORBIDDEN`. The answer is `welcome`. Its fields and the refusals are [on their own page](/docs/protocol/connection/#hello-and-welcome).

### ping

```json
{"v":1,"op":"ping","t1":8123.4}
```

`t1` is any number. The answer is `pong` with the same `t1`, and with `t2` and `t3`, the relay's time when it received the ping and when it answered. See [clock samples](/docs/protocol/connection/#clock-samples).

Pings count toward the rate limit.

## Messages

### send

```json
{"v":1,"op":"send","event":"volume","data":{"level":7}}
{"v":1,"op":"send","event":"show","data":{"slide":3},"to":{"group":"screens"}}
```

| Field | Meaning |
| --- | --- |
| `event` | Name of the message, 1 to 64 bytes. Yours to choose. |
| `data` | Any JSON value, up to 16 KiB. Required, so send `null` if there is nothing to say. |
| `to` | Host only, and required there: `"all"`, `{"member":"p3"}` or `{"group":"screens"}`. An object must have exactly one of the two keys. |
| `requestId` | Optional. Only repeated in an `error`. |

Success has no answer. The relay passes the message on to everyone in `to` who is connected at that moment and forgets it. An empty group is no error.

| Code | When |
| --- | --- |
| `TOO_LARGE` | `event` or `data` is over its limit |
| `HOST_AWAY` | From a participant, while the room is not `active` |
| `MEMBER_AWAY` | The one participant in `to` has lost its connection |
| `NOT_FOUND` | No such participant, or it has left |
| `FORBIDDEN` | A participant used `to`. Also if the frame has a field that only the relay may set: `from`, `seq`, `epoch`, `receivedAt`, `estimatedSentAt` or `uncertaintyMs`. |
| `RATE_LIMITED` | Also when a host's messages add up to more bytes, counted for every recipient, than the room may [deliver](/docs/protocol/limits/#rates) |

Without a `requestId` you cannot tell which message an error is about.

### message

```json
{"v":1,"op":"message","from":"p1","event":"volume","data":{"level":7},"epoch":1,"receivedAt":24005.2,"seq":91,"estimatedSentAt":23982.1,"uncertaintyMs":25.3}
{"v":1,"op":"message","from":"host","event":"show","data":{"slide":3},"epoch":1,"receivedAt":24011.8}
```

| Field | To | Meaning |
| --- | --- | --- |
| `from` | Both | Member ID of the sender, from its connection |
| `event`, `data` | Both | As sent |
| `receivedAt` | Both | Relay time when the relay read it |
| `epoch` | Both | As in `welcome` |
| `seq` | Host | Counts the inputs of all participants: 1, 2, 3. Starts again with every `epoch`. |
| `estimatedSentAt` | Host | `receivedAt` minus half the round trip that the relay measured for the sender. `null` until it has measured three times on this connection. |
| `uncertaintyMs` | Host | How far off that estimate can be. `null` in the same case. |

Participants never get a `seq`. A gap in it would tell them about traffic they cannot see.

## Membership

### leave

```json
{"v":1,"op":"leave","requestId":"r7"}
```

Participant only. Gives up the seat. After the `ack` the relay closes the connection with code 1000, and the host gets `presence` with `departed`. [Saying goodbye](/docs/protocol/connection/#saying-goodbye) explains what to do without an `ack`.

### close

```json
{"v":1,"op":"close","requestId":"r8"}
```

Host only. Ends the room for everyone. The host gets `ack` and close code 1000, participants get `CLOSED`. Everything that the relay stored about the room is deleted.

### kick

```json
{"v":1,"op":"kick","requestId":"r9","member":"p3"}
```

Host only. Removes a participant, which gets `KICKED` if it is connected. Its secrets stop working. Nothing keeps the person from joining again as a new participant with the code. `NOT_FOUND` if there is no such participant, which is also what a repetition gets.

### group

```json
{"v":1,"op":"group","requestId":"r10","member":"p3","group":"screens","action":"add"}
```

Host only. `action` is `add` or `remove`. A group is a name of 1 to 64 bytes and exists while somebody is in it. Membership outlives lost connections, takeovers and restarts of the relay. After the `ack` to `remove`, nothing sent to the group reaches that participant.

| Code | When |
| --- | --- |
| `NOT_FOUND` | No such participant |
| `FULL` | The participant is in 16 groups already |

### presence

```json
{"v":1,"op":"presence","member":"p3","state":"disconnected"}
```

To the host. `state` is `online`, `disconnected` or `departed`, as explained under [the state of the room](/docs/protocol/connection/#the-state-of-the-room).

### hostStatus

```json
{"v":1,"op":"hostStatus","status":"active"}
```

To participants. `status` is `active` or `suspended`.

## Snapshots and recovery

### checkpoint and state

```json
{"v":1,"op":"checkpoint","requestId":"r11","revision":4,"schema":1,"data":{"deck":[3,1,2]}}
{"v":1,"op":"state","requestId":"r12","revision":0,"schema":1,"data":{"slide":3}}
```

Host only. Both replace a stored value. A `checkpoint` is private to hosts. A `state` is public: the relay sends it to every connected participant, and to others with their `welcome`.

| Field | Meaning |
| --- | --- |
| `revision` | The revision you replace, 0 for the first one. The two kinds count separately. |
| `schema` | A whole number from 0 for the format of your data. The relay keeps it and does not interpret it. |
| `data` | Any JSON value, up to 256 KiB for `checkpoint` and 32 KiB for `state` |

The answer is `{"v":1,"op":"ack","requestId":"r11","revision":5}`. `revision` is the new one, for the next write. The `ack` comes after the value has been stored. What that is worth is in `durability` of the `welcome`.

Participants get the public state without its `schema`:

```json
{"v":1,"op":"state","revision":1,"data":{"slide":3}}
```

| Code | When |
| --- | --- |
| `TOO_LARGE` | `data` is over its limit |
| `CONFLICT` | `revision` is not the stored one. Nothing was changed. If a repeated write gets this, the first attempt may have worked: compare with `load`. |
| `RATE_LIMITED` | Also if sending the state to everyone is more than the room may deliver. It was not stored. |

### load

```json
{"v":1,"op":"load","requestId":"r13","kind":"checkpoint"}
```

Host only. `kind` is `checkpoint` or `state`.

```json
{"v":1,"op":"snapshot","requestId":"r13","snapshot":{"revision":5,"generation":1,"schema":1,"savedAt":1798790400000,"data":{"deck":[3,1,2]}}}
```

`snapshot` is `null` if nothing was stored. `generation` is that of the host that wrote it, and `savedAt` is wall-clock time.

### ready

```json
{"v":1,"op":"ready","requestId":"r14"}
```

Host only. Ends `restoring`: participants get `hostStatus` with `active`, and their messages flow again. Load and apply the checkpoint, and set the public state, before you send it. In a room that is active already it only gets an `ack`.

### recovery

```json
{"v":1,"op":"recovery","requestId":"r15","action":"issue"}
```

```json
{"v":1,"op":"credential","requestId":"r15","credential":"A4R7H92XJD7ESNJZ"}
```

Host only. Issues a code with which another device can [take over the room](/docs/protocol/http/#take-over-a-room) once this host is gone. A new code replaces the one before. It stays valid after a takeover. `"action":"revoke"` makes it invalid and gets an `ack`.

Whoever has the code can become the host. Never send it to participants.

### transfer

```json
{"v":1,"op":"transfer","requestId":"r16"}
```

Host only. Pauses the room as if the host had just come back, and answers with a `credential` too. This code works while the host is still connected, once, and for 5 minutes. Send a last `checkpoint` before you show it. `ready` takes the code back and continues the room.

## Time

### mark

```json
{"v":1,"op":"mark","requestId":"r17","clockEpoch":"-_0m2yIm","deadline":41500}
```

```json
{"v":1,"op":"marked","requestId":"r17","clockEpoch":"-_0m2yIm","deadline":41500,"epoch":1,"seq":118}
```

Host only. Asks when everything from before a moment has arrived. The relay sends `marked` after its clock has passed `deadline`. Every input after that has a `receivedAt` later than `deadline`. Inputs before it can be later too, so compare the times. `seq` is the last input before this frame.

Markers end with the host's connection. Ask again after a reconnect.

| Code | When |
| --- | --- |
| `STALE_CLOCK` | `clockEpoch` is not the current one, so `deadline` means nothing any more |
| `MALFORMED` | Also if `deadline` is more than 60 seconds ahead |
| `RATE_LIMITED` | Also if 16 markers are waiting |

### timing

```json
{"v":1,"op":"timing","requestId":"r18"}
```

```json
{"v":1,"op":"timing","requestId":"r18","members":[{"member":"p1","rttMs":24.1,"jitterMs":3.8,"ageMs":155.5}]}
```

Host only. Tells what the relay measured with its own pings: round trip, variation, and the age of the last measurement. A participant that is missing has no usable measurement on its current connection.

## Collections

A collection is a question that the relay keeps, together with the answers. [Collections](/docs/concepts/collections/) explains what they are for. There are two kinds:

| `kind` | Further fields | Answers |
| --- | --- | --- |
| `choice` | `choices`: 1 to 64 different strings of 1 to 64 bytes | One per participant. The host sees only the counts. |
| `payload` | `maxBytes`: 1 to 2,048. `maxPerMember`: 1 to 100. | JSON values, which the host reads in pages |

`collection.submit` is for participants, everything else for the host. For a closed collection, results stay available for 30 minutes. After that every operation on it gets `EXPIRED`. An unknown ID gets `NOT_FOUND`.

### collection.create

```json
{"v":1,"op":"collection.create","requestId":"r19","key":"k-1","target":"all","prompt":"Lunch?","durationMs":60000,"kind":"choice","choices":["Pizza","Salad"]}
```

| Field | Meaning |
| --- | --- |
| `key` | Chosen by you, 1 to 128 characters. The same key returns the collection it created before, so repeating is safe. |
| `target` | Who may answer, in the form of `to` in [`send`](#send). Checked when somebody answers, so a group can change meanwhile. |
| `prompt` | Any JSON value, up to 4 KiB |
| `durationMs` | 1 to 86,400,000, which is 24 hours |
| `kind` and its fields | See above |

The answer describes the collection:

```json
{"v":1,"op":"collection","requestId":"r19","collection":{"id":"VX3mPq0aZk2T","target":"all","prompt":"Lunch?","status":"open","closesAt":101500,"expiresAt":null,"revision":1,"total":0,"cursor":"VX3mPq0aZk2T.0","kind":"choice","choices":["Pizza","Salad"],"counts":{"Pizza":0,"Salad":0}}}
```

| Field | Meaning |
| --- | --- |
| `status` | `open` or `closed` |
| `closesAt`, `expiresAt` | Relay time at which it closes, and at which the results are deleted. `expiresAt` is `null` while it is open. |
| `revision` | Goes up with every answer and when it closes |
| `total` | Number of answers |
| `cursor` | The position after the last answer |
| `counts` | Only for `choice`. Every choice with its number. |

`TOO_LARGE` if the prompt is. `FULL` if the room has 8 open collections, or had 1,000 in all.

### collection.get

```json
{"v":1,"op":"collection.get","requestId":"r20","collection":"VX3mPq0aZk2T","ifRevision":1}
```

Gives the same answer with the current figures. If `revision` is still the optional `ifRevision`, `collection` is `null`. The relay does not report new answers by itself, so this is how the host sees them.

### collection.close

```json
{"v":1,"op":"collection.close","requestId":"r21","collection":"VX3mPq0aZk2T"}
```

Gives the same answer, with final figures: no answer is accepted afterwards. Closing it again changes nothing. When the time runs out instead, the relay closes the collection and sends the host `collection.closed`.

### collection.list

```json
{"v":1,"op":"collection.list","requestId":"r22"}
```

```json
{"v":1,"op":"collections","requestId":"r22","collections":[{"id":"VX3mPq0aZk2T","kind":"choice","status":"closed"}]}
```

Every collection of the room that has not expired. A device that took over finds them this way.

### collection.read

```json
{"v":1,"op":"collection.read","requestId":"r23","collection":"b7Yw1cNn4RfE","after":"b7Yw1cNn4RfE.20","limit":50}
```

```json
{"v":1,"op":"page","requestId":"r23","items":[{"id":"p2/s-1","member":"p2","data":"More plants","at":1798790431207}],"next":"b7Yw1cNn4RfE.21","highWater":"b7Yw1cNn4RfE.21","hasMore":false}
```

Only for `payload`. A `choice` gets `FORBIDDEN`, since this would show who chose what.

| Field | Meaning |
| --- | --- |
| `limit` | 1 to 100. A page can have fewer items, because it also ends at 64 KiB. |
| `after` | Optional. Continue behind this cursor, which is the `next` of the last page. |
| `until` | Optional. Stop at this cursor. Use the `highWater` of the first page, so that reading comes to an end although new answers arrive. |
| `hasMore` | Whether there is more before `highWater` |

Reading deletes nothing. An `id` is unique in the collection, which helps if a page is read twice. `at` is wall-clock time. A cursor of another collection gets `MALFORMED`.

### collection.submit

```json
{"v":1,"op":"collection.submit","requestId":"r3","collection":"VX3mPq0aZk2T","submission":"s-1","data":"Salad"}
```

```json
{"v":1,"op":"receipt","requestId":"r3","receipt":{"id":"s-1","choice":"Salad"}}
```

Participant only. Choose a new `submission` for every answer and keep it when you repeat the request: the same one gets its receipt again, also after the collection has closed. The `receipt` comes after the answer has been stored. `choice` is only there for that kind. This works while the host is away.

| Code | When |
| --- | --- |
| `ALREADY_SUBMITTED` | You have given as many answers as allowed |
| `COLLECTION_CLOSED` | It was closed, or its time is over |
| `FORBIDDEN` | You are not in its `target` |
| `MALFORMED` | Also if `data` is not one of the choices |
| `TOO_LARGE` | `data` is over `maxBytes`, or over 2 KiB |
| `CONFLICT` | This `submission` was stored before with other data |
| `FULL` | The answers of the room take up 16 MiB |

### What participants hear

```json
{"v":1,"op":"collection.opened","collection":{"id":"VX3mPq0aZk2T","prompt":"Lunch?","closesAt":101500,"submitted":[],"kind":"choice","choices":["Pizza","Salad"]}}
{"v":1,"op":"collection.closed","collection":"VX3mPq0aZk2T"}
{"v":1,"op":"collection.revoked","collection":"VX3mPq0aZk2T"}
```

| Operation | When |
| --- | --- |
| `collection.opened` | A collection for you was created, or you joined the group it is for. `submitted` has your receipts so far. |
| `collection.closed` | It no longer accepts answers. The host gets this too if the time ran out. |
| `collection.revoked` | You are no longer in the group it is for. What you answered still counts. |

Participants never learn the target, the totals or the revision. Those who were away find the open ones in `collections` of their `welcome`.

## error

```json
{"v":1,"op":"error","requestId":"r9","code":"NOT_FOUND","retryable":false}
```

| Field | Meaning |
| --- | --- |
| `requestId` | That of the request, if it had one |
| `code` | One of the [error codes](/docs/reference/errors/). Newer relays may send others. |
| `retryable` | Whether the same request can succeed later |

Without a `requestId` you cannot tell which frame was refused. It can be a `send` without one, a `ping` beyond the rate, a second `hello` or a frame that the relay could not read. Or it announces the [end of the connection](/docs/protocol/connection/#the-end-of-a-connection).
