---
title: Hosts and participants
description: The two roles in a room, what each may do, how the host knows who is there, and whom to trust.
---

A room has exactly one host, the app that opened it or took it over. Every other app or device in the room is a participant, up to the room's limit. The role is fixed when a device enters: `app.host()`, `app.resumeHost()` and `app.adopt()` give you a host, `app.join()` and `app.resume()` a participant.

The role is about the protocol, not about the person or the kind of device. A participant can be a phone in someone's hand, a screen that only shows things, or a program that reports a sensor. A host can be a web page on a laptop, or a Node.js program without a screen that runs for days. What each is for is up to your app.

## What each may do

| | Host | Participant |
| --- | --- | --- |
| Send to | One participant, a group or everyone | The host |
| Sees who is in the room | Yes | No, unless the host tells |
| Public state | Writes and reads | Reads |
| Checkpoint | Writes and reads | Never learns that one exists |
| Groups | Creates them and changes who is in them | Is not told which it is in |
| Polls and boxes | Opens, reads, closes | Answers the ones meant for it |
| Remove someone | `player.kick()` | Only itself, with `leave()` |
| End the room | `room.close()` | No |

The relay enforces this. It takes the sender and the role from the connection, not from the message, so a modified participant cannot act as the host or as somebody else.

## Identity

The relay gives each participant an ID such as `p7`. It is `player.id` on both sides.

- The ID stays the same through lost connections, and when another device takes over as host. It also stays when the participant's app restarts and [resumes](/docs/concepts/reconnection/#after-a-reload-or-restart), as after a reload in a browser.
- It is never given to anyone else in the same room, so a late reply cannot reach the wrong person.
- It means nothing outside the room. Every room counts from `p1`, so the same ID in another room is somebody else.

An ID stands for one seat, not for a person. Someone who leaves and joins again, or opens the app a second time, is a new participant. ConnKit has no accounts and no names. If you want names, for people or for devices, have the participant send one and let the host keep it:

```ts title="host.ts"
import { createClient, type Player } from "@connkit/sdk";

interface Board {
  input: { hello: { name: string } };
  output: { welcome: { name: string } };
}
const app = createClient<Board>({ appId: "board" });
const room = await app.host();
const names = new Map<string, string>(); // By participant ID

room.on("hello", (player, { name }) => {
  const clean = String(name).trim().slice(0, 30) || "Guest";
  names.set(player.id, clean);
  player.send("welcome", { name: clean });
});
room.onLeave((player) => names.delete(player.id));
```

## Presence

`room.players` is a map of everyone who has a seat, in the order in which they joined. It includes those who are reconnecting. Three events tell the host about changes:

| Event | When | `player.online` |
| --- | --- | --- |
| `onJoin` | Somebody new is connected | `true` |
| `onPresence` with `disconnected` | The connection was lost. The seat is kept. | `false` |
| `onPresence` with `online` | They have a new connection | `true` |
| `onLeave` | They left, were kicked, or did not come back within 90 seconds | `false` |

```ts title="host.ts"
function welcome(player: Player<Board>) {
  player.send("welcome", { name: names.get(player.id) ?? "Guest" });
}
room.onJoin(welcome);
room.onPresence((player, state) => {
  if (state === "online") welcome(player); // They may have missed messages.
});
```

Keep two things in mind:

- **`online` can come without `disconnected` before it.** A phone often has a new connection before the relay has noticed that the old one is dead. Always treat `online` as "this device may have missed something".
- **`disconnected` can be late.** A closed connection is noticed at once. A phone that drops out of the Wi-Fi without a word is noticed after up to 30 seconds.

When the host itself was away, it learns on its return what happened in the meantime. `onJoin`, `onPresence` and `onLeave` are called for the differences. After a takeover or a restart the host app is new and has no listeners from before, so start from `room.players` instead.

Participants get no presence of each other. If they should see who is there, put the list into the public state.

## Kick and leave

`await player.kick()` removes a participant, connected or not. Their app gets `KICKED` in `onClose`, or `INVALID_CREDENTIAL` if it was offline at that moment and comes back later. Their secrets stop working. `onLeave` is called on the host as for any other departure.

Kicking is not a ban. Whoever still has the code can join again as somebody new, with a new ID. ConnKit cannot recognize the device. An app that should keep people out can handle `KICKED` by not offering to join again, but a determined visitor can get around that.

`player.leave()` gives up a seat at once. Without it, as when someone closes the app or the browser tab, the seat is kept for 90 seconds. `onClose` is not called after your own `leave()`.

## Trust

ConnKit assumes that the person who opens the room is trusted by the people in it, and that nobody else is.

**The host is trusted.** It sees all input, decides all results and can tell different things to different participants. Nobody checks it. If that is not acceptable, for example for a game about money, do not run the logic on a visitor's device.

**Participants are not.** Anyone with the code can connect with their own program and send any JSON. TypeScript types describe your own apps, not what arrives. Check on the host:

- **The shape.** Pass [`validate`](/docs/guides/validate-data/) functions. Input that fails never reaches your listener.
- **Whether it is allowed now.** Is it this player's turn? Is the round open? Has this action been counted already?
- **How text is used.** Treat what a participant wrote as text, never as code. In a browser, use `textContent` and not `innerHTML`.

Participants cannot read each other's input, private messages or the checkpoint. They can read everything in the public state and every broadcast, also what your app does not show. Never broadcast an answer before the question is closed.

The relay is trusted too. Whoever runs it can read what passes through it.

## Next steps

- [Validate data](/docs/guides/validate-data/) shows how to check input.
- [Groups](/docs/guides/groups/) shows how to address teams, or screens and phones.
- [Identity and secrets](/docs/concepts/identity/) explains how the relay recognizes a returning device.
