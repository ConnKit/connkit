# ConnKit

ConnKit connects devices. One app opens a room and runs the application logic. Phones, screens, laptops and other devices join it with a code, and a relay carries messages and shared state between them. Use it for a remote control, screens that show the same thing, state shared between devices, or a game that a whole audience joins. You write no server code.

**[Documentation](https://connkit.dev/docs/)** · **[Quickstart](https://connkit.dev/docs/quickstart/)** · **[Live examples](https://connkit.dev/docs/examples/)** · **[Roadmap](https://connkit.dev/docs/project/roadmap/)**

> [!NOTE]
> **Everything in ConnKit is a beta right now** and can still change. It is not on npm yet and runs from this repository. Phone testing has covered a few recovery checks with Chrome on one iPhone. Android and load testing are still open. See [project status](https://connkit.dev/docs/project/status/).

## Try the buzzer

You need [Node](https://nodejs.org) 24 or later and [pnpm](https://pnpm.io) 12.

```sh
pnpm install
pnpm buzzer --lan
```

Open the printed host page on the laptop, then scan its QR code with phones on the same network. After installation it works without internet access.

Without `--lan` only the laptop itself can connect. With it, anyone on the network can reach the relay and traffic is not encrypted, so use a network you trust. If phones cannot connect, see [Local network](https://connkit.dev/docs/self-hosting/local-network/).

`pnpm voting`, `pnpm suggestions` and `pnpm cards` run the [other examples](https://connkit.dev/docs/examples/).

## What it looks like

A phone that changes the volume of a screen:

```ts
import { createClient } from "@connkit/sdk";

interface Remote {
  input: { volume: number }; // Participants to host
  state: { volume: number }; // Everyone has the latest, also who joins later
  output: {};
}
const app = createClient<Remote>({ appId: "remote" });

// The screen is the host. It decides.
const room = await app.host();
let volume = 5;
showCode(room.code, room.joinUrl("join/"));
room.on("volume", (phone, step) => {
  volume = Math.min(10, Math.max(0, volume + (step > 0 ? 1 : -1)));
  room.setState({ volume }).catch(console.error);
});

// Any phone is a participant.
const phone = await app.join(code);
if (phone.state) show(phone.state.volume);
phone.onState((state) => show(state.volume));
louder.onclick = () => phone.send("volume", 1);
```

Types describe your own apps, but anyone in the room can send anything, so a real host [validates what it receives](https://connkit.dev/docs/guides/validate-data/).

The SDK is for browsers and also runs in Node. Other programs can speak the [protocol](https://connkit.dev/docs/protocol/overview/), and bindings for more platforms are planned.

| To | Read |
| --- | --- |
| Build something step by step | [Remote control](https://connkit.dev/docs/tutorials/remote-control/), [screens in sync](https://connkit.dev/docs/tutorials/screens-in-sync/), [shared list](https://connkit.dev/docs/tutorials/shared-list/), [buzzer](https://connkit.dev/docs/tutorials/buzzer/) |
| Understand how it works | [Architecture](https://connkit.dev/docs/concepts/architecture/), [state](https://connkit.dev/docs/concepts/state/), [reconnection](https://connkit.dev/docs/concepts/reconnection/) |
| Solve one problem | [Lost connections](https://connkit.dev/docs/guides/handle-disconnects/), [taking over a room](https://connkit.dev/docs/guides/take-over-a-room/), [polls](https://connkit.dev/docs/guides/polls-and-answers/), [React](https://connkit.dev/docs/guides/react/) |
| Look something up | [SDK reference](https://connkit.dev/docs/reference/client/), [errors](https://connkit.dev/docs/reference/errors/), [`connkit` command](https://connkit.dev/docs/self-hosting/cli/) |

## Develop

| Command | Purpose |
| --- | --- |
| `pnpm check` | Check for private infrastructure references and the licences of the packages, then build, type check and test everything, including the protocol fixtures from Python 3. |
| `pnpm test:browser` | Play the examples in Chromium, with lost connections. First run `pnpm --filter @connkit/e2e exec playwright install chromium-headless-shell`. |
| `pnpm --filter @connkit/docs dev` | Serve the documentation at `http://localhost:4321/docs/` |
| `pnpm test:packages` | Install the packed packages in an empty folder and use them |

| Path | Contents |
| --- | --- |
| [`packages/protocol`](packages/protocol) | Wire format, validators, error registry and [fixtures](packages/protocol/fixtures) for other languages |
| [`packages/core`](packages/core) | Room state machine, codes, tickets and quotas, without any transport |
| [`packages/store-sqlite`](packages/store-sqlite) | Keeps rooms on disk |
| [`packages/transport`](packages/transport) | HTTP and WebSocket handling for servers |
| [`packages/sdk`](packages/sdk) | The SDK, for hosts and participants |
| [`packages/react`](packages/react) | React bindings |
| [`apps/local`](apps/local) | The `connkit` command: relay and static files |
| [`apps/examples`](apps/examples) | Publishing for the [live examples](https://examples.connkit.dev/) |
| [`apps/docs`](apps/docs) | The website and documentation at [connkit.dev](https://connkit.dev) |
| [`examples`](examples) | Static example apps: a buzzer with fair rounds, cards, voting and suggestions. [Play them](https://connkit.dev/docs/examples/) |
| [`tests`](tests) | Cross-package, simulated network, browser and packaging tests |

## Design

The documentation describes what ConnKit does today. These files hold the reasons and plans.

- [Technical specification](docs/specification.md) covers the SDK, protocol, timing and recovery.
- [Audience collections](docs/audience.md) describes polls, submissions and batch reads.
- [Run it on a local network](docs/local-deployment.md) covers Wi-Fi, certificates and restarts.
- [Real device checklist](docs/real-device-checklist.md) lists what has to be tried on physical phones.
- [Implementation plan](docs/implementation-plan.md) defines milestones and release criteria.
- [Transport decision](docs/decisions/0001-transport.md) records why the relay uses `ws`, with a [reproducible comparison](prototypes/m0/README.md).

## Licence

Copyright 2026 Matthew McCaskill.

- **The relay** is under the [GNU Affero General Public License 3.0](apps/local/LICENSE) (`AGPL-3.0-only`): `apps/local`, `packages/core`, `packages/transport` and `packages/store-sqlite`.
- **Everything else** is under the [Apache License 2.0](LICENSE), including the SDK, the React bindings, the protocol and the examples.

Work of others in `.claude/skills` keeps its own licence. What all this means for your app is in the [documentation](https://connkit.dev/docs/project/licence/). Before you contribute code, read [CONTRIBUTING.md](CONTRIBUTING.md).
