---
title: Managed service
description: Use ConnKit's own relay instead of running one. What is different, and what state it is in.
---

With the managed service your apps connect over the internet and you run no relay. The devices do not have to be on one network, and web pages can be published on any static host.

:::note[Private beta]
The service is in private beta. It is free and by invitation, and an application has to be set up for you. Until you have one, [run your own relay](/docs/self-hosting/relay/). The same code works with both.
:::

The [live examples](/docs/examples/) use the service. Open one to try it on your own devices.

## Use it

Give the client the address of the service and the ID of your application:

```ts title="app.ts"
import { createClient } from "@connkit/sdk";

interface Slides {
  input: { next: null };
  output: { show: { slide: number } };
}

export const app = createClient<Slides>({
  appId: "your-app",
  endpoint: "https://relay.connkit.dev",
});
```

Nothing else changes. The service speaks the same [protocol](/docs/protocol/overview/) as `connkit serve`, and the SDK is the same. In a browser without `endpoint`, the SDK uses the origin that served the page, which is right for a relay of your own. In Node.js you always set it.

## Settings of an application

An application has settings that a relay of your own does not have. These lead to `FORBIDDEN` if an app does not fit them:

- **Origins.** For apps in a browser: the list of sites whose pages may use the application, for example `https://quiz.example`. Pages from elsewhere are refused. This protects you from other websites, but it is no proof of identity, since a program outside a browser can claim any origin.
- **Closed creation.** Only somebody with an access key can open rooms. Joining needs no key.
- **Reserved codes.** A room code such as `GALA` can be kept for you, so that it is the same at every event. Only somebody with an access key can open a room with it.

## Access keys

An access key starts with `ck_`. You need one only to open a room with a reserved code, or if creation is closed:

```ts title="host.ts"
import { app } from "./app";

declare const keyInput: HTMLInputElement;

export async function openRoom() {
  return app.host({ code: "GALA", accessKey: keyInput.value });
}
```

:::caution
An access key is a secret. Do not put it into a web page or an app that you give to others: everybody who has it could read the key. Let the person who hosts enter it. A host program on your own computer can read it from its environment.
:::

Participants never need a key. Neither does a host that reconnects, returns to its room or takes one over.

## Refusals you can meet

The service limits applications and networks, which a relay of your own does not. `host`, `join` and `adopt` then reject with a [`ConnKitError`](/docs/reference/errors/) that has one of these codes:

| Code | Meaning | What to do |
| --- | --- | --- |
| `FORBIDDEN` | The settings do not allow this: another origin, creation without a key, or a reserved code | Check the settings and the key. Trying again does not help. |
| `TOO_MANY_ROOMS` | Too many rooms were opened from this network without an access key | End one, or try again in a few minutes |
| `RATE_LIMITED` | Too many requests at once from this client or network | Wait a moment. `join` does that by itself. |
| `LIMIT_REACHED` | An allowance of the application is used up. Running rooms can end with this code too. | Trying again does not help. Show the message. |

Show the message of the error to the person, and offer another attempt if `error.retryable` is `true`. [Refusals](/docs/concepts/refusals/) has the pattern.

Open a room when somebody asks for one, not as soon as the app starts. Otherwise every visit to a web page uses one up.

## What happens when it restarts

Rooms are stored, and `room.durability` is `"disk"`: confirmed checkpoints, public state and answers outlive a restart. Connections are interrupted for a moment. The SDK reconnects by itself, and host and participants continue in the same room. Messages that were sent during the interruption are lost, as with every [lost connection](/docs/concepts/reconnection/).

## What the service can see

The connection is encrypted between each device and the service. It is not encrypted from device to device. The service handles messages, and stores public state, checkpoints and answers as your application sends them. Do not send anything that it should not be able to read.

## What is not settled

The beta is free. Its limits have not been published, and nothing is promised about availability. Paid plans come [later](/docs/project/roadmap/). For an event that must not fail, have a [relay on a laptop](/docs/self-hosting/local-network/) ready. [Project status](/docs/project/status/) says what has been tested.

## Next steps

- [Run a relay](/docs/self-hosting/relay/) yourself.
- [Security](/docs/guides/security/) lists what a room code protects and what it does not.
- [Roadmap](/docs/project/roadmap/) has the plans for the service.
