# @connkit/react

> **Beta.** Names, limits and behaviour can [still change](https://connkit.dev/docs/project/status/).

React bindings for [`@connkit/sdk`](https://connkit.dev/docs/reference/client/). The connection lives outside of components, so rendering and remounting never create or leave a room.

```tsx
import { createClient, type HostRoom } from "@connkit/sdk";
import { Connection, useConnection, useHost } from "@connkit/react";

interface Show { input: { next: null }; output: { slide: number } }
const app = createClient<Show>({ appId: "show" });
const connection = new Connection<HostRoom<Show>>();
void connection.open(() => app.host());

export function Page() {
  const state = useConnection(connection);
  return state.phase === "open" ? <Lobby room={state.room} /> : <p>{state.phase}</p>;
}
function Lobby({ room }: { room: HostRoom<Show> }) {
  const { players } = useHost(room);
  return <p>Code {room.code}, {players.length} devices</p>;
}
```

- [Use ConnKit with React](https://connkit.dev/docs/guides/react/)
- [Reference](https://connkit.dev/docs/reference/react/)

Copyright 2026 Matthew McCaskill. Licensed under [Apache-2.0](LICENSE).
