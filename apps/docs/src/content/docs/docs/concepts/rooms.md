---
title: Rooms
description: App IDs, room codes, the states of a room, its seats and the ways it ends.
---

A room is where one host and its participants meet. It has a code that people type or scan, a limited number of seats and a life that starts with `app.host()` and ends when the host closes it or stays away for too long.

```ts title="host.ts"
import { createClient } from "@connkit/sdk";

const app = createClient({ appId: "whiteboard" });
const room = await app.host({ maxPlayers: 12 });

document.querySelector("#code")!.textContent = room.code;
document.querySelector<HTMLAnchorElement>("#link")!.href = room.joinUrl("join/");
```

`joinUrl()` is for participants in a browser. It returns the address of a web page with the code in it, for a link or a QR code. Any other app needs only the code.

## App ID

The app ID keeps apps apart. Two apps on one relay can have rooms with the same code, and a code of one app never leads into a room of the other. The host and its participants must use the same ID.

An app ID has up to 64 lowercase letters, digits and hyphens, and starts and ends with a letter or digit. It is public, since it is in the code of every copy of your app. On your own relay you make one up. It needs no registration.

## Room codes

`app.host()` returns a room with a random code of six characters from this alphabet:

```text
23456789ABCDEFGHJKMNPQRSTWXYZ
```

It leaves out `0`, `1`, `I`, `L`, `O`, `U` and `V`, which are easy to confuse on a projector.

Spaces around a code and lowercase letters do not matter when joining. Spaces or dashes inside it do. `app.join()` rejects with `NOT_FOUND`, without asking the relay, if the text cannot be a code.

### Choose a code yourself

```ts
const room = await app.host({ code: "GALA" });
```

Your own code has 4 to 16 letters `A` to `Z` and digits, including the ones that the alphabet leaves out. If another room of the same app has it, `host()` rejects with `CODE_TAKEN`. A room keeps its code until it ends, so that can be your own room from an app that crashed or a browser tab you have closed. On the managed service a code can also be reserved.

### A code is not a password

Whoever has the code can join while the room is active. Codes are short enough to read out, so do not rely on them to keep people out. If that matters, let the host decide: [kick](/docs/concepts/hosts-and-participants/#kick-and-leave) whoever should not be there, or send private things only to participants you have checked.

### A code is not an identity either

When a room ends its code is free, and a later room can get the same one. Each room therefore also has a `sessionId` that is never used again. Secrets, seats and state belong to that. A device that returns to a room by its secret can never end up in another room that has the code now.

Store `sessionId`, not the code, if you keep results of several events.

## States

| State | What it means | Joining | Input to the host | Answers to polls |
| --- | --- | --- | --- | --- |
| Pending | Created, but the host's WebSocket is not there yet | No | No | No |
| Active | A host is connected and ready | Yes | Yes | Yes |
| Suspended | The host is gone. Participants stay and wait. | No | No | Yes |
| Restoring | A host is connected and has not called `ready()` yet | No | No | Yes |
| Ended | Over for everyone. Nothing leads back. | No | No | No |

These events move a room from one state to the next:

| From | Event | To |
| --- | --- | --- |
| Pending | The host connects. This is when `app.host()` resolves. | Active |
| Pending | It does not connect within 30 seconds | Ended |
| Active | The host's connection is lost, or silent for 30 seconds | Suspended |
| Active | The host starts a [transfer](/docs/guides/take-over-a-room/) | Restoring |
| Suspended | The host comes back, or another device adopts the room | Restoring |
| Suspended | 15 minutes have passed since the room was last active | Ended |
| Restoring | The host calls `ready()` | Active |
| Restoring | The host's connection is lost | Suspended |
| Restoring | 2 minutes pass without `ready()` | Suspended. The host can still call `ready()`, but now another device may take over as well. |
| Any | The host calls `close()` | Ended |

The times are those of the `connkit` command and cannot be set on its command line.

Your code sees less than that:

- The host has `room.status`, which is `active` or `restoring`. After a lost connection the SDK calls `ready` by itself, because the app still has its memory. After `resumeHost()` or `adopt()` your app has to do it. See [Reconnection](/docs/concepts/reconnection/#the-host-calls-ready).
- A participant has `player.hostOnline`, which is true only while the room is active, and `player.onHostChange()`.

The 15 minutes start when the room stops being active. A host that returns has 2 minutes to get ready, even if the 15 run out meanwhile. If it does not get ready, the room is suspended again, and ends at once if the time is over.

## Seats

A room has 100 seats unless you pass `maxPlayers`, which can be up to 250 on your own relay. More than that is refused with `MALFORMED`. The host does not take a seat.

A seat belongs to one participant from the moment the relay issues a ticket until the participant has left, was kicked or stayed away for more than 90 seconds. A phone in someone's pocket therefore still has its seat for a while. That keeps a place for someone who is only reconnecting, but it also means that a room can be full with fewer people than seats in view.

If no seat is free, `app.join()` rejects at once with `FULL`. It does not wait, since nobody knows when a seat will be free. `error.retryable` is true, so a button to try again makes sense.

`FULL` from `app.host()` is about the relay, which keeps at most 64 rooms by default. See [Relay limits](/docs/self-hosting/limits/).

## How a room ends

| Cause | What participants get in `onClose` |
| --- | --- |
| The host calls `room.close()` | `CLOSED` |
| No host for 15 minutes | `EXPIRED` |
| A relay that keeps rooms in memory is stopped | `CLOSED`, or `EXPIRED` for a device that comes back afterwards |
| The allowance of an app on the managed service is used up | `LIMIT_REACHED` |

A device that was offline when the room ended hears of it when it comes back. It gets `CLOSED` if the host ended the room, and `EXPIRED` in every other case. The relay remembers the last 256 rooms that were ended by their hosts, by session ID and only in memory. For older ones, and after a restart of the relay, the answer is `EXPIRED` too.

`app.resume()` and `app.resumeHost()` resolve to `undefined` in all of these cases.

With the room go its state, checkpoint, groups, answers and secrets. There is no archive. Export what you want to keep before you close the room.

Closing the host app or its browser tab does not end the room. The relay cannot tell that from a lost connection, so it waits. To end a room, call `room.close()`.

### close is repeated until it is confirmed

`room.close()` returns at once, and the room object is finished: no listener is called any more, not even `onClose`. In the background the SDK sends the request and waits for the relay's confirmation. If the connection breaks before that, it reconnects and asks again, for up to 60 seconds. Repeating it is harmless, because a room ends only once.

This works only while the app runs. If someone closes it right after `close()` on a bad network, the relay may never hear of it, and the room ends 15 minutes later instead. A participant's `leave()` works the same way, with 90 seconds.

## Next steps

- [Hosts and participants](/docs/concepts/hosts-and-participants/) explains what happens inside a room.
- [Reconnection](/docs/concepts/reconnection/) explains the time limits above.
- [Host room](/docs/reference/host-room/) lists every member of the object that `host()` returns.
