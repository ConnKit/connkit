# ConnKit

ConnKit is a multiplayer SDK and relay for live interactive applications. A host page runs the application logic, and participants join from their own devices with a room code. Applications are static pages. They need no server code.

It is in early development and not published yet. The local relay works. It does not reconnect dropped players, so a phone that goes to sleep has to join again and a host that reloads ends its room. That arrives in the next milestone.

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

Types describe your own pages, but anyone can send anything, so pass `validate` functions for what the host receives. The [buzzer](examples/buzzer/src) shows this. `connkit serve <folder>` serves an app: `index.html` is the host page and `join/index.html` the player page.

## Develop

| Command | Purpose |
| --- | --- |
| `pnpm check` | Build, type check and test everything. Also checks the protocol fixtures from Python 3. |
| `pnpm test:browser` | Play the buzzer in Chromium. First run `pnpm --filter @connkit/e2e exec playwright install chromium-headless-shell`. |
| `pnpm test:packages` | Install the packed packages in an empty folder and use them |

| Path | Contents |
| --- | --- |
| [`packages/protocol`](packages/protocol) | Wire format, validators, error registry and [fixtures](packages/protocol/fixtures) for other languages |
| [`packages/core`](packages/core) | Room state machine, codes, tickets and quotas, without any transport |
| [`packages/sdk`](packages/sdk) | Client for host and player pages |
| [`apps/local`](apps/local) | The `connkit` command: relay and static files |
| [`examples/buzzer`](examples/buzzer) | Static example app |
| [`tests`](tests) | Cross-package, browser and packaging tests |

## Design

- [Technical specification](docs/specification.md) covers the SDK, protocol, timing and recovery.
- [Audience collections](docs/audience.md) describes polls, submissions and batch reads.
- [Implementation plan](docs/implementation-plan.md) defines milestones and release criteria.
- [Transport decision](docs/decisions/0001-transport.md) records why the relay uses `ws`, with a [reproducible comparison](prototypes/m0/README.md).
