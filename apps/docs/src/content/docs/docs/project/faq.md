---
title: Frequently asked questions
description: Short answers about servers, offline use, devices, platforms, hosting and price.
---

## Is it only for web pages?

No. ConnKit connects devices and the apps on them, and the relay does not care what an app is made of. What exists today is one SDK, in TypeScript. It runs in browsers and in Node.js 24 or later, so a script that reads a sensor can report to a dashboard, or a program without a screen can be the host. Anything else can speak the [protocol](/docs/protocol/write-a-client/). Bindings for other platforms are [planned](/docs/project/roadmap/).

## Do I need a server?

You need a relay, but you write no code for it. Run `connkit serve` on a laptop, or use the [managed service](/docs/managed-service/), which is in private beta. The logic of your app runs in the host app. If your apps are web pages, they can be static files.

## Does it work offline?

Yes, on a local network. Devices need to reach the relay, but not the internet. `connkit serve` also serves web pages, so phones need only the laptop and a Wi-Fi network. Such pages must not load fonts or scripts from elsewhere. See [Local network](/docs/self-hosting/local-network/).

## Is it peer to peer?

No. Every message goes through the relay, also between two devices on the same table. That way it works between networks, one device can replace another as the host, and a room outlives the connection of anybody in it. The price is a longer way for each message.

## How many devices can join?

A room has 100 seats unless you set `maxPlayers`, and at most 250 on a relay of your own. How many of them a laptop and a Wi-Fi network can serve has not been measured, so try it with your devices. See [Limits](/docs/self-hosting/limits/). Rooms for thousands are [planned](/docs/project/roadmap/).

## Can I use it without TypeScript?

Yes. The SDK is plain JavaScript with types on the side. Leave out the type argument: `createClient({ appId: "my-app" })`. You then have no help from the compiler, so check incoming data with [`validate`](/docs/guides/validate-data/). In TypeScript you should do that as well, because types do not exist at run time.

## Can I use it in a web page without a bundler?

Not out of the box yet. The SDK is made of ES modules that import `@connkit/protocol` by its name, which a browser cannot resolve by itself. You would have to copy both packages next to your pages and add an [import map](https://developer.mozilla.org/en-US/docs/Web/HTML/Reference/Elements/script/type/importmap). A bundler such as Vite or esbuild does that for you, and its output is static files.

## Does it need React?

No. `@connkit/react` is an addition for those who use it. The SDK works with any framework or none.

## Can a native app or a game engine take part?

Yes, as host or participant, if it can use HTTP, WebSocket and JSON. There is no SDK for it yet, so you would [write a client](/docs/protocol/write-a-client/) for the open protocol. Bindings for platforms other than the web are [planned](/docs/project/roadmap/). An app that shows web content can also use the SDK in there.

## Can I use it without a browser?

Yes. The SDK also runs in Node.js 24 or later, as host or participant, if you set `endpoint`. In a browser it remembers its room through a reload, in `sessionStorage`. Node.js has no such place, so pass a `store` in the [client options](/docs/reference/client/) if the program has to return to its room after a restart.

## Can I put my web pages on another server?

With the managed service, yes: on any static web host whose origin is in the settings of your application. `connkit serve` accepts pages in a browser only from its own address, so it has to serve them itself. Apps outside a browser can connect from anywhere that reaches the relay.

## Is it free?

You can run the relay yourself without paying anybody. The code is [open source](/docs/project/licence/), and your app can have any licence. The managed service is free during its beta, which is by invitation. Paid plans come later.

## How is it different from a WebSocket library?

A library such as Socket.IO connects clients to a server that you write and run. In ConnKit there is no server code: one of the devices is in charge, and the relay only passes messages on.

| | WebSocket library | ConnKit |
| --- | --- | --- |
| Your logic runs | On your server | In the host app |
| Rooms with codes, seats and presence | You build them | Included |
| Devices that come back | Connection only, or with some state | Same member in the same room, also after a page reload |
| State for late joiners | You build it | Public state |
| Somebody cheats | Your server can prevent it | The host decides. A participant cannot overrule it, but the host itself can cheat. |
| Good for | Any live feature of a service with users and a database | Devices that are together for a while: an event, a game, a presentation, a remote control, sensors and a dashboard |

If you have a server that must own the data, use a library.

## Can somebody read or disturb my room?

Whoever has the code can join. Participants receive only what the host sends them, and cannot send in the name of others. The relay can read everything. `connkit serve --lan` does not encrypt unless you add a [certificate](/docs/self-hosting/https/). See [Security](/docs/guides/security/).

## What happens if the host's device breaks?

Participants stay connected and wait, for up to 15 minutes. Another device can [take over the room](/docs/guides/take-over-a-room/) if the host has saved checkpoints and you have a recovery code.

## Are messages guaranteed to arrive?

No. What is sent during an outage is lost, and nothing is sent twice. Put what everybody must have into [public state](/docs/concepts/state/), and use [collections](/docs/concepts/collections/) for answers that must count exactly once.
