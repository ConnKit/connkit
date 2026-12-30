# ConnKit

ConnKit is a multiplayer SDK and relay for live interactive applications. A host page runs the application logic, and participants join from their own devices with a room code. Applications are static pages. They need no server code.

It is in early development and not published yet. The local relay works. Players and hosts reconnect by themselves and keep their place through lost Wi-Fi, sleep and page reloads. This has been tested in simulation and desktop Chromium, [not yet on real phones](docs/results/m2.md).

## Try the buzzer

You need [Node](https://nodejs.org) 24 or later and [pnpm](https://pnpm.io) 12.

```sh
pnpm install
pnpm buzzer --lan
```

Open the printed host page on the laptop, then scan its QR code with phones on the same network. After installation it works without internet access.

Without `--lan` only the laptop itself can connect. With it, anyone on the network can reach the relay and traffic is not encrypted, so use a network you trust. If phones cannot connect:

- Choose the right address with `--address` if the laptop has several.
- Allow the port (4000) through the laptop's firewall.
- Guest networks often block devices from reaching each other. Try another network or a phone hotspot.

`pnpm voting --lan` runs the other example, where the host page counts votes.

## Write an app

```ts
import { createClient } from "@connkit/sdk";

interface Quiz {
  input: { buzz: { round: number } }; // Players to host
  output: { open: { round: number }; accepted: null }; // Host to players
}
const app = createClient<Quiz>({ appId: "quiz" });

// Host page
const room = await app.host();
showCode(room.code, room.joinUrl("join/"));
room.on("buzz", (player, { round }) => player.send("accepted", null));
room.broadcast("open", { round: 1 });

// Player page, in join/
const player = await app.join(code);
player.on("open", ({ round }) => enableButton(() => player.send("buzz", { round })));
```

Types describe your own pages, but anyone can send anything, so pass `validate` functions for what the host receives. The [buzzer](examples/buzzer/src) shows this. Connections come and go, so an app should handle that:

- Nothing is queued. `send` returns `SENT`, or why it did not, and messages missed during an outage are gone.
- When `room.onPresence` reports a player `online`, send them the current state. `player.onConnection`, `player.onHostChange` and `room.onConnection` report outages for the page to show.
- Start a page with `app.resume(code)` or `app.resumeHost()`, and join or create a room only if that finds none. The host page's own state is not kept.
- `clock.now()` and `clock.at()` use the relay's time on every device. Check `clock.status.synchronized` before relying on it.
- `room.mark(deadline)` resolves when no input received before the deadline can still arrive.

`connkit serve <folder>` serves an app: `index.html` is the host page and `join/index.html` the player page.

## Develop

| Command | Purpose |
| --- | --- |
| `pnpm check` | Build, type check and test everything. Also checks the protocol fixtures from Python 3. |
| `pnpm test:browser` | Play both examples in Chromium, with lost connections. First run `pnpm --filter @connkit/e2e exec playwright install chromium-headless-shell`. |
| `pnpm test:packages` | Install the packed packages in an empty folder and use them |

| Path | Contents |
| --- | --- |
| [`packages/protocol`](packages/protocol) | Wire format, validators, error registry and [fixtures](packages/protocol/fixtures) for other languages |
| [`packages/core`](packages/core) | Room state machine, codes, tickets and quotas, without any transport |
| [`packages/sdk`](packages/sdk) | Client for host and player pages |
| [`apps/local`](apps/local) | The `connkit` command: relay and static files |
| [`examples`](examples) | Static example apps: a buzzer with fair rounds, and voting |
| [`tests`](tests) | Cross-package, simulated network, browser and packaging tests |

## Design

- [Technical specification](docs/specification.md) covers the SDK, protocol, timing and recovery.
- [Audience collections](docs/audience.md) describes polls, submissions and batch reads.
- [Real device checklist](docs/real-device-checklist.md) lists what has to be tried on physical phones.
- [Implementation plan](docs/implementation-plan.md) defines milestones and release criteria.
- [Transport decision](docs/decisions/0001-transport.md) records why the relay uses `ws`, with a [reproducible comparison](prototypes/m0/README.md).
