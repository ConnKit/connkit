---
title: Client
description: createClient and the calls that open, join and return to a room.
---

```ts title="app.ts"
import { createClient } from "@connkit/sdk";

interface Events {
  input: { move: number };
  output: { moved: number };
}
export const app = createClient<Events>({ appId: "remote" });
```

| Option | Type | Meaning |
| --- | --- | --- |
| `appId` | `string` | Required. Lowercase letters, digits and hyphens. Both pages use the same one. |
| `endpoint` | `string` | Origin of the relay. Defaults to the origin that served the page. |
| `validate` | `Validators` | Functions that check incoming data. Return the value, or throw. |
| `checkpoint` | `{ schema, read? }` | How this version of the host page saves its state. |
| `store` | `SessionStore \| null` | Where the tab keeps what it needs to return. Defaults to `sessionStorage`. |
| `messages` | `Messages` | Replacement error text, for translation. |

| Call | Result |
| --- | --- |
| `app.host(options?)` | Opens a room. |
| `app.join(code)` | Enters a room as a new participant. |
| `app.resume(code?)` | Returns this tab to the room it was in, as the same participant. `undefined` if there is none. |
| `app.resumeHost()` | Returns the host to its room, or `undefined`. Everyone waits until you call `room.ready()`. |
| `app.adopt(code, credential)` | Takes over as host from another device. Everyone waits until you call `room.ready()`. |
