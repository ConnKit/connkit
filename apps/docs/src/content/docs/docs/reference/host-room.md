---
title: HostRoom
description: Every method and event of a room on the host's side, with parameters, limits and the errors it can report.
---

`HostRoom` is a room as its host sees it. You get one from [`app.host()`](/docs/reference/client/#apphostoptions), [`app.resumeHost()`](/docs/reference/client/#appresumehost) or [`app.adopt()`](/docs/reference/client/#appadoptcode-credential). The same object lasts as long as the app runs and the room exists, through lost connections.

```ts title="room.ts"
import { createClient, type HostRoom } from "@connkit/sdk";

export interface Show {
  input: { vote: { song: number } };
  output: { playing: { song: number }; thanks: null };
  state: { song: number; votes: number };
  checkpoint: { song: number; voters: string[] };
}
export const app = createClient<Show>({ appId: "show", checkpoint: { schema: 1 } });
export const room: HostRoom<Show> = await app.host();
```

| Task | Members |
| --- | --- |
| Invite | [`code`](#roomcode), [`joinUrl`](#roomjoinurlpath), [`players`](#roomplayers), [`onJoin`](#roomonjoinlistener), [`onPresence`](#roomonpresencelistener), [`onLeave`](#roomonleavelistener) |
| Exchange messages | [`on`](#roomonevent-listener), [`broadcast`](#roombroadcastevent-data), [`sendTo`](#roomsendtomemberid-event-data), [`group`](#roomgroupname), [`addToGroup`](#roomaddtogroupgroup-player), [`removeFromGroup`](#roomremovefromgroupgroup-player) |
| Share and save | [`setState`](#roomsetstatedata), [`state`](#roomstate), [`checkpoint`](#roomcheckpointdata), [`getCheckpoint`](#roomgetcheckpoint), [`durability`](#roomdurability) |
| Change the host | [`status`](#roomstatus), [`ready`](#roomreadyoptions), [`recoveryCode`](#roomrecoverycode), [`revokeRecoveryCode`](#roomrevokerecoverycode), [`transfer`](#roomtransfersave) |
| Ask everyone | [`createPoll`](#roomcreatepollsettings), [`createCollection`](#roomcreatecollectionsettings), [`collections`](#roomcollections), [`onCollectionClosed`](#roomoncollectionclosedlistener) |
| Time | [`clock`](#roomclock), [`mark`](#roommarkdeadline), [`timing`](#roomtiming) |
| Connection | [`connected`](#roomconnected), [`stats`](#roomstats), [`onConnection`](#roomonconnectionlistener), [`onError`](#roomonerrorlistener), [`onClose`](#roomoncloselistener), [`onChange`](#roomonchangelistener), [`close`](#roomclose), [`sessionId`](#roomsessionid) |

Every `on…` method returns an `Unsubscribe`, a function that removes the listener.

## When a request fails

Every method that returns a promise asks the relay. All of them can reject with these codes, so the methods below list only what is special to them:

| Code | When |
| --- | --- |
| `DISCONNECTED` | There is no connection, or it was lost before the answer. See below. |
| `UNREACHABLE` | The relay did not answer within 10 s |
| `RATE_LIMITED` | More than 200 messages per second, with bursts of 400, or more than 1 MiB per second, with bursts of 4 MiB |
| `NOT_SAVED` | The relay could not store the change. Nothing has changed. |
| The code of `onClose` | The room is over for this device |

A lost connection is handled in two ways:

| Methods | While the connection is down |
| --- | --- |
| `addToGroup`, `removeFromGroup`, `getCheckpoint`, `ready`, `revokeRecoveryCode`, `createPoll`, `createCollection`, `collections.list`, `collections.get`, and everything on a [`Poll` or `Box`](/docs/reference/collections/) | Wait, and are repeated when the connection is back. Repeating them is harmless. |
| `checkpoint`, `setState`, `player.kick`, `mark`, `timing`, `recoveryCode`, `transfer` | Reject with `DISCONNECTED`. The relay may have done it or not. |

## Invite participants

### room.code

`string`. The [room code](/docs/concepts/rooms/) that others join with, in capitals.

### room.joinUrl(path)

```ts
joinUrl(path: string): string
```

For participants who join in a browser: the address of a web page with `?code=` and this room's code added. `path` is relative to the current page, in Node.js to the `endpoint`, or it is an absolute address. If the relay serves the page and has an address on the local network (`connkit serve --lan`), the link uses that address, so it also works when the host page is open at `localhost`.

```ts
const link = room.joinUrl("join/"); // http://192.168.1.5:4000/join/?code=K7M2QX
```

### room.players

`ReadonlyMap<string, Player>`. Everyone in the room by ID, in joining order, including those who are reconnecting. The map is live. Empty after `close` and after `onClose`.

After `resumeHost` or `adopt` it already has the participants who were there before.

### Player

One participant as the host sees it. The same object is passed to every listener while the participant is in the room, so you can compare it or use it as a key.

| Member | Type | Meaning |
| --- | --- | --- |
| `id` | `string` | Unique in the room and never used again, such as `p1`. Equal to the participant's own `participant.id`. Not a secret. |
| `online` | `boolean` | False while they are reconnecting, and after they left |
| `groups` | `readonly string[]` | The groups they are in, as the relay last confirmed |
| `send(event, data)` | `SendResult` | See below |
| `kick()` | `Promise<void>` | See below |

### player.send(event, data)

```ts
send(event: string, data: Data): SendResult
```

Sends an `output` event to this participant only. Returns a [`SendResult`](/docs/reference/participant/#sendresult) at once: `PAUSED` if the participant is not online, in which case the message is dropped. Throws `INVALID_DATA` if the data cannot be written as JSON and `TOO_LARGE` beyond 16 KiB.

If the participant's connection is lost at the same moment, `onError` gets `MEMBER_AWAY`.

### player.kick()

```ts
kick(): Promise<void>
```

Removes the participant, connected or not. They get `KICKED`, or `INVALID_CREDENTIAL` if they were offline and come back later, and `onLeave` is called here. They can join again as someone new while the room is open. Rejects with `NOT_FOUND` if they have left already.

### room.onJoin(listener)

```ts
onJoin(listener: (player: Player) => void): Unsubscribe
```

Someone entered for the first time. Not called for those who were already there after `resumeHost` or `adopt`, nor for someone who comes back. After an outage of the host it is called for everyone who is new.

### room.onPresence(listener)

```ts
onPresence(listener: (player: Player, state: "online" | "disconnected") => void): Unsubscribe
```

A participant lost its connection, or has a new one. `online` can come without `disconnected` before it. Either way they missed the messages sent in between, so send them what they need:

```ts title="room.ts"
declare const song: number;
room.onPresence((player, state) => {
  if (state === "online") player.send("playing", { song });
});
```

They get the public state by themselves.

### room.onLeave(listener)

```ts
onLeave(listener: (player: Player) => void): Unsubscribe
```

A participant left, was kicked, or did not come back within 90 s. While the host is away, nobody loses their seat for being away too. `player.online` is false and `player.groups` is empty by now.

## Messages

### room.on(event, listener)

```ts
on(event: string, listener: (player: Player, data: Data, timing: InputTiming) => void): Unsubscribe
```

Called for each `input` event of that name, in the order in which the relay received them. `data` is what the [validator](/docs/reference/client/#validators) returned, or unchecked without one. Messages that fail validation go to `onError` instead.

| `InputTiming` | Type | Meaning |
| --- | --- | --- |
| `seq` | `number` | Increases with every input of any participant in the room |
| `epoch` | `number` | Increases when the relay restarts, after which `seq` starts again |
| `receivedAt` | `number` | [Relay time](/docs/reference/clock/) at which the relay read the message |
| `estimatedSentAt` | `number \| null` | `receivedAt` minus half the sender's round trip. An assumption, not an observation. `null` until the relay has measured the connection. |
| `uncertaintyMs` | `number \| null` | How far the estimate can be off |

```ts title="room.ts"
room.on("vote", (player, { song }, { receivedAt }) => {
  console.log(player.id, song, receivedAt);
  player.send("thanks", null);
});
```

### room.broadcast(event, data)

```ts
broadcast(event: string, data: Data): SendResult
```

Sends an `output` event to every participant who is online, not back to the host. Returns and throws like `player.send`, but never returns `PAUSED`: a room without anyone in it is fine.

What the host sends may add up to 8 MiB per second in one room, counted once per recipient, with bursts of 16 MiB. Beyond that the message is dropped and `onError` gets `RATE_LIMITED`.

### room.sendTo(memberId, event, data)

```ts
sendTo(memberId: string, event: string, data: Data): SendResult
```

The same as `player.send` for someone whom you know only by ID, such as the `memberId` of an [answer](/docs/reference/collections/#boxreadoptions). Returns `PAUSED` if nobody with this ID is online, also if they have left.

### room.group(name)

```ts
group(name: string): { send(event: string, data: Data): SendResult }
```

`send` reaches everyone who is in the group and online when the message arrives at the relay. An empty or unknown group is no error.

### room.addToGroup(group, player)

```ts
addToGroup(group: string, player: Player): Promise<void>
```

Resolves once the relay has added the participant. They stay in the group through lost connections, a change of host and, with `--data`, a restart of the relay, until they leave the room. Adding them twice has no effect.

`group` takes 1 to 64 bytes. There is nothing to create first. One participant can be in 16 groups.

| Rejects with | When |
| --- | --- |
| `NOT_FOUND` | They have left the room |
| `FULL` | They are in 16 groups already |
| `MALFORMED` | The name is empty or too long |

```ts title="room.ts"
room.onJoin(async (player) => {
  try {
    await room.addToGroup(room.players.size % 2 ? "red" : "blue", player);
    room.group("red").send("playing", { song: 1 });
  } catch (error) {
    console.warn(error); // For example if they have left already
  }
});
```

### room.removeFromGroup(group, player)

```ts
removeFromGroup(group: string, player: Player): Promise<void>
```

Resolves once nothing that you send to the group from now on can reach the participant. Rejects with `NOT_FOUND` if they have left the room. Removing someone who is not in the group has no effect.

See [Groups](/docs/guides/groups/).

## State and checkpoints

### room.setState(data)

```ts
setState(data: State): Promise<{ revision: number }>
```

Replaces the public state. Every participant gets it, and newcomers and returning ones get the latest one with their connection. It is replaced as a whole, not merged. Up to 32 KiB of JSON.

Resolves once the relay has stored it. Calls are processed one after the other, and each sends the data as it was when you called. Do not change the object afterwards, since `room.state` returns that same object. Pass a new one each time.

| Rejects with | When |
| --- | --- |
| `TOO_LARGE`, `INVALID_DATA` | More than 32 KiB, or not JSON. Nothing was sent. |
| `DISCONNECTED`, `UNREACHABLE` | It may have been stored or not. Set the current state again when `onConnection` says `online`. |
| `RATE_LIMITED` | Too many bytes, as for `broadcast` |
| `CONFLICT` | The relay has another revision than this host expected. Call it again with the current state. |

```ts title="room.ts"
const publish = (state: Show["state"]) => room.setState(state).catch((error) => console.warn(error));
publish({ song: 1, votes: 0 });
```

It may be called while the room is `restoring`.

### room.state

The last state that `setState` has stored, or `undefined`. After `resumeHost` or `adopt` it is the one that the earlier host published. It is not validated here.

### room.checkpoint(data)

```ts
checkpoint(data: Checkpoint): Promise<{ revision: number }>
```

Saves what this app, or another device, needs to continue the room, in place of the last checkpoint. Only a host can read it. Up to 256 KiB of JSON. It is stored with the `schema` of your [`checkpoint` option](/docs/reference/client/#checkpointoptions).

Await it before you announce anything that must not be lost. It rejects like `setState`, except that `RATE_LIMITED` is only about what you send, not about recipients. 15 full checkpoints in a row are fine, and then one every quarter of a second.

```ts title="room.ts"
declare const voters: string[];
await room.checkpoint({ song: 2, voters }); // First save,
room.broadcast("playing", { song: 2 }); // then tell everyone.
```

### room.getCheckpoint()

```ts
getCheckpoint(): Promise<Checkpoint | undefined>
```

The last checkpoint, or `undefined` if there is none.

| `Checkpoint` | Type | Meaning |
| --- | --- | --- |
| `data` | Your type | What was saved, after your `read` function if you have one |
| `revision` | `number` | Counts the saves of this room, from 1 |
| `schema` | `number` | The version under which it was saved |
| `savedAt` | `number` | Wall-clock time of the relay in milliseconds |

Rejects with `INCOMPATIBLE` if this version of the app cannot use it. `error.cause` is what `read` threw.

### room.durability

`"memory" | "disk"`. What a resolved `checkpoint`, `setState` or answer survives: with `disk` also a [restart of the relay](/docs/self-hosting/restarts/), with `memory` only the loss of this device.

## Change the host

### room.status

`"active" | "restoring"`. A new room is `active`. It is `restoring` after `resumeHost` and `adopt` until `ready`, and during a `transfer`. Meanwhile participants see `hostOnline` as false, their messages are refused and nobody can join. You can send, set the state and change groups.

A room without a ready host ends with `EXPIRED` 15 minutes after it was last active. A host that returns shortly before that still gets 2 minutes to call `ready`.

### room.ready(options?)

```ts
ready(options?: { restart?: boolean }): Promise<void>
```

Lets the room continue after `resumeHost` or `adopt`, or takes back a `transfer`. Publish the restored state first.

Rejects with `NOT_RESTORED` unless `getCheckpoint` has returned a checkpoint, since participants would otherwise meet a host that knows nothing. Pass `restart: true` to start over on purpose, and if you save no checkpoints.

After a mere loss of connection you do not need it. The SDK calls it for you, after your `onConnection` listeners have run.

```ts title="takeover.ts"
import { app, type Show } from "./room";

declare function restore(saved: Show["checkpoint"] | undefined): Show["state"];

export async function takeOver(code: string, credential: string) {
  const next = await app.adopt(code, credential);
  const saved = await next.getCheckpoint();
  await next.setState(restore(saved?.data));
  await next.ready({ restart: saved === undefined });
  return next;
}
```

### room.recoveryCode()

```ts
recoveryCode(): Promise<string>
```

A code such as `MQGQ-PCPS-49ZH-8C2B`, with which another device can take over by `app.adopt` when this one is gone. It works until the next call, until `revokeRecoveryCode`, or until the room ends. A takeover does not use it up, so the new host should issue its own.

:::caution
Whoever has this code can become the host. Never show it to participants.
:::

### room.revokeRecoveryCode()

```ts
revokeRecoveryCode(): Promise<void>
```

Makes the current recovery code useless.

### room.transfer(save?)

```ts
transfer(save?: () => unknown): Promise<string>
```

Hands the room over while this device still works:

1. The room becomes `restoring`. Every input that the relay had accepted before has arrived here.
2. `save` runs and is awaited. Make the final checkpoint in it.
3. The promise resolves to a code for `app.adopt`. It works once, within 5 minutes.
4. When the other device uses it, this host gets `STALE_HOST` in `onClose`.

Until step 4, `room.ready()` takes everything back. If `transfer` rejects, for example because `save` threw, the room continues here.

```ts title="room.ts"
declare const current: Show["checkpoint"];
const handover = await room.transfer(() => room.checkpoint(current));
```

See [Take over a room](/docs/guides/take-over-a-room/).

## Questions to participants

### room.createPoll(settings)

```ts
createPoll(settings: PollSettings): Promise<Poll>
```

Lets every participant choose once. The relay counts. Settings, limits and errors are in [Collections](/docs/reference/collections/#pollsettings-and-boxsettings).

### room.createCollection(settings)

```ts
createCollection(settings: BoxSettings): Promise<Box>
```

Collects answers of any JSON shape, which you read in pages. See [Collections](/docs/reference/collections/#box).

### room.collections

Finds polls and boxes of this room, also those that an earlier host created.

| Method | Resolves to |
| --- | --- |
| `collections.list()` | `{ id: string; kind: "choice" \| "payload"; closed: boolean }[]`, oldest first, without those whose results have been deleted |
| `collections.get(id)` | The `Poll` or `Box`. Check its `kind`. Rejects with `NOT_FOUND`, or with `EXPIRED` once the results have been deleted. |

```ts title="room.ts"
for (const { id, kind } of await room.collections.list()) {
  const found = await room.collections.get(id);
  if (found.kind === "choice") console.log(kind, await found.results());
}
```

### room.onCollectionClosed(listener)

```ts
onCollectionClosed(listener: (id: string) => void): Unsubscribe
```

The time of a poll or box ran out. Not called when you closed it with `close`, nor for what happened while this host was disconnected.

## Time

### room.clock

The room's [`Clock`](/docs/reference/clock/).

### room.mark(deadline)

```ts
mark(deadline: number): Promise<Mark>
```

Resolves once this host has received every input that reached the relay up to `deadline`, a relay time. Inputs that come later have a later `receivedAt`. Use it to close a round without losing an input that is still on its way from the relay.

`Mark` is `{ seq: number; deadline: number }`. `seq` is that of the last input before it.

| Rejects with | When |
| --- | --- |
| `MALFORMED` | `deadline` is more than 60 s ahead |
| `STALE_CLOCK` | The relay's time base was reset |
| `RATE_LIMITED` | 16 marks are waiting already |
| `DISCONNECTED` | The connection was lost first. Ask again once it is back. |

```ts title="room.ts"
const end = room.clock.now() + 5_000;
await room.mark(end);
console.log("Every vote received before the end is here");
```

### room.timing()

```ts
timing(): Promise<ReadonlyMap<string, PlayerTiming>>
```

Round trips by participant ID, measured by the relay without trusting the participant's device. Someone whose connection is new or lost is missing.

| `PlayerTiming` | Type | Meaning |
| --- | --- | --- |
| `rttMs` | `number` | Round trip, from the fastest recent samples |
| `jitterMs` | `number` | How much it varies |
| `ageMs` | `number` | Age of the newest sample. The relay takes one about every 10 s. |

See [Fair timing](/docs/guides/fair-timing/).

## Connection

### room.connected

`boolean`. Whether this device is connected to the relay now.

### room.stats

`ConnectionStats`, a new object with each read:

| Field | Type | Meaning |
| --- | --- | --- |
| `state` | `ConnectionState` | `"online"`, `"reconnecting"`, or `"closed"` when the room is over for this device |
| `rttMs`, `jitterMs` | `number \| null` | As in [`clock.status`](/docs/reference/clock/#clockstatus) |
| `bufferedBytes` | `number` | What this device has not sent yet |
| `reconnects` | `number` | How often the connection was restored |

### room.onConnection(listener)

```ts
onConnection(listener: (state: "online" | "reconnecting") => void): Unsubscribe
```

The connection was lost and is being restored, or is back. Not called for the first connection. Messages sent by either side in between are gone.

### room.onError(listener)

```ts
onError(listener: (error: ConnKitError) => void): Unsubscribe
```

The relay refused a message you sent, or a message failed validation. The connection stays usable. A failed request does not appear here, since its promise rejects.

### room.onClose(listener)

```ts
onClose(listener: (error: ConnKitError) => void): Unsubscribe
```

The room is over for this host: `STALE_HOST` if another device took over, `REPLACED` if the same host returned elsewhere, such as in another tab, `CLOSED` or `EXPIRED` if it ended. Called once. A lost connection alone does not cause it, and neither does your own `close`.

### room.onChange(listener)

```ts
onChange(listener: () => void): Unsubscribe
```

Something that this object shows may be different now: participants, groups, state, status or connection. Meant for user interface libraries that read everything again, as [`@connkit/react`](/docs/reference/react/) does. Application events do not count.

### room.close()

```ts
close(): void
```

Ends the room for everyone and frees its code. Participants get `CLOSED`. All listeners are removed, and `onClose` is not called here.

It returns at once. The SDK repeats it in the background for up to a minute until the relay has confirmed it, as long as the app keeps running. If the app is closed first, the room waits 15 minutes for its host.

### room.sessionId

`string`. Identifies the room at the relay, while a `code` can be used again later. Useful in logs. Not a secret.
