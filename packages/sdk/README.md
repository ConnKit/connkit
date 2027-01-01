# @connkit/sdk

> **Beta.** Names, limits and behaviour can [still change](https://connkit.dev/docs/project/status/).

Connect devices in a few lines of code. One app hosts a room, others join it with a code, and a [relay](https://connkit.dev/docs/self-hosting/relay/) carries messages and shared state between them.

```ts
import { createClient } from "@connkit/sdk";

interface Remote {
  input: { next: null }; // Participants to host
  output: { slide: number }; // Host to participants
}
const app = createClient<Remote>({ appId: "remote" });

// On the screen
const room = await app.host();
let slide = 1;
room.on("next", () => void room.broadcast("slide", ++slide));

// On a phone
const phone = await app.join(code);
phone.on("slide", (slide) => show(slide));
phone.send("next", null);
```

It runs in browsers, and in Node 24 or later with `endpoint` set to the address of the relay. It reconnects by itself, and never delivers a message late: what was sent while a device was away is gone.

- [Installation](https://connkit.dev/docs/installation/), also while the package is not on npm
- [Reference](https://connkit.dev/docs/reference/client/)
- [Handle disconnects](https://connkit.dev/docs/guides/handle-disconnects/)

Copyright 2026 Matthew McCaskill. Licensed under [Apache-2.0](LICENSE).
