---
title: Glossary
description: The words that the ConnKit documentation uses, each with one meaning.
---

One word stands for one thing in this documentation. Where the SDK has another name for it, the entry says so.

| Word | Meaning |
| --- | --- |
| **Access key** | A secret that starts with `ck_`. Some applications on the [managed service](/docs/managed-service/) need it to open rooms. |
| **Adopt** | To become the host of a running room on another device, with a recovery or transfer code. Also called taking over. See [Take over a room](/docs/guides/take-over-a-room/). |
| **App ID** | The name of your application, `appId` in the SDK. Rooms of different app IDs never meet, even if they have the same code. |
| **Broadcast** | A message from the host to all participants who are connected. |
| **Checkpoint** | Data that the host stores on the relay for its own return or for another host. Participants never see it. See [State](/docs/concepts/state/). |
| **Clock epoch** | The time base of relay time. It changes when a relay starts again, and then earlier times mean nothing. |
| **Collection** | A question to participants whose answers the relay keeps, until 30 minutes after it closes or until the room ends. See [Collections](/docs/concepts/collections/). |
| **Durability** | What confirmed data survives: `memory` means the loss of the host device, `disk` also a restart of the relay. |
| **Event** | The name of a message, such as `buzz`. You choose the names. |
| **Frame** | One JSON object in one WebSocket message. Only matters if you read the [protocol](/docs/protocol/overview/). |
| **Generation** | A number that goes up each time another device becomes the host. It is how the relay recognizes a former host. |
| **Group** | A named set of participants that the host sends to at once. See [Groups](/docs/guides/groups/). |
| **Host** | The app that opened the room, and the device it runs on. It makes the decisions. Not the relay, and not a web host. |
| **Input** | A message from a participant to the host. |
| **Join link** | For apps in a browser: the address of the participant's page with the room code in it. `room.joinUrl()` makes one, and a QR code can carry it. |
| **Managed service** | The relay that ConnKit runs, in private beta. See [Managed service](/docs/managed-service/). |
| **Marker** | The relay's promise that every input from before a moment has arrived. `room.mark()` asks for one. See [Fair timing](/docs/guides/fair-timing/). |
| **Member** | The host or a participant. Each has a member ID in the room, which stays the same after a reconnect. |
| **Participant** | Any other app or device that joined the room: a phone, a screen, a script that reads a sensor. |
| **Player** | The object with which the host's SDK represents a participant. In the text, "player" is used only for games. |
| **Poll** | A collection with fixed choices. The relay counts, and the host sees only totals. |
| **Presence** | Whether a participant is online, disconnected or gone for good. |
| **Public state** | A value that the host sets and every participant has, also those who join later. See [State](/docs/concepts/state/). |
| **Ready** | What a host declares when it has restored its state after coming back or taking over. Until then the room waits. |
| **Receipt** | The confirmation that an answer to a collection is stored. |
| **Recovery code** | A secret code with which another device can take over the room once the host is gone. Never for participants. |
| **Relay** | The server between the host and the participants. It passes messages on and stores state, but knows nothing about your app. |
| **Relay time** | The clock of the relay in milliseconds, which every device in the room can read. See [Time](/docs/concepts/time/). |
| **Restoring** | The state of a room whose host is connected and not ready yet. |
| **Room** | One host and its participants. It ends when the host closes it or stays away for too long. See [Rooms](/docs/concepts/rooms/). |
| **Room code** | The short code that people enter to join. Not a secret, and free for another room after the end. |
| **Seat** | The place of a participant in a room. It counts toward `maxPlayers` and is kept for a while when the connection is lost. |
| **Session ID** | The unique ID of a room, `sessionId`. Unlike the code, it is never used again. |
| **Suspended** | The state of a room that waits for its host. Participants stay connected and their messages are refused. |
| **Ticket** | Permission to open one connection, valid once and for 30 seconds. The SDK deals with it. |
| **Transfer code** | A secret code for handing the room to another device on purpose. Works once. |
