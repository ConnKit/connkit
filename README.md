# ConnKit

ConnKit connects devices. One app opens a room and runs the application logic. Phones, screens, laptops and other devices join it with a code, and a relay carries messages and shared state between them. Use it for a remote control, screens that show the same thing, state shared between devices, or a game that a whole audience joins. It needs no server code.

The SDK is for browsers and also runs in Node. Other programs can use the [protocol](packages/protocol), and bindings for more platforms are planned.

**[connkit.dev](https://connkit.dev)** has the [quickstart](https://connkit.dev/docs/quickstart/) and the [documentation](https://connkit.dev/docs/).

It is in early development and not published yet. The local relay works. Players and hosts reconnect by themselves and keep their place through lost Wi-Fi, sleep and page reloads. If the host device is lost, a second one can continue the event. This has been tested in simulation and desktop Chromium, [not yet on real devices](docs/results/m3.md).

## Try the buzzer

You need [Node](https://nodejs.org) 24 or later and [pnpm](https://pnpm.io) 12.

```sh
pnpm install
pnpm buzzer --lan
```

Open the printed host page on the laptop, then scan its QR code with phones on the same network. After installation it works without internet access.

Without `--lan` only the laptop itself can connect. With it, anyone on the network can reach the relay and traffic is not encrypted, so use a network you trust. [Run it on a local network](docs/local-deployment.md) explains what to do if phones cannot connect, and how to add encryption and keep rooms through a restart.

Run the other examples the same way:

| Command | Shows |
| --- | --- |
| `pnpm cards --lan` | Private hands, and a game that a second host device can take over. Uses React. |
| `pnpm voting --lan` | Votes that the relay counts, so the host page only asks for totals |
| `pnpm suggestions --lan` | Written answers that the host reads in pages |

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
- Start a page with `app.resume(code)` or `app.resumeHost()`, and join or create a room only if that finds none. The host page has to save its own state, as described next.
- `app.join(code)` waits up to 20 s for a relay that restarts or is busy, or a host that is away, so show that it is busy. A full room fails at once. When any call fails, `error.retryable` says whether a button to try again makes sense.
- `clock.now()` and `clock.at()` use the relay's time on every device. Check `clock.status.synchronized` before relying on it.
- `room.mark(deadline)` resolves when no input received before the deadline can still arrive.

### Survive the loss of the host

The host page saves what another device would need, and gets a code to write down. Never show that code to players.

```ts
const app = createClient<Quiz>({ appId: "quiz", checkpoint: { schema: 1 } });

await room.checkpoint(game); // First save, then tell players.
player.send("accepted", null);
await room.setState({ round: 1 }); // Public. Every player has the latest one as player.state.
const recovery = await room.recoveryCode();

// Another device, once the first one is gone. Players stay connected and wait.
const next = await app.adopt(code, recovery);
const saved = await next.getCheckpoint();
restore(saved.data); // Leave out players who are no longer in next.players.
await next.ready(); // Now the event goes on.
```

- `app.resumeHost()` also needs `ready`. Without a saved state call `ready({ restart: true })`.
- `await room.transfer(save)` hands over on purpose. It pauses the room and returns a code for one use.
- If `checkpoint` rejects with `DISCONNECTED`, it may have been saved or not. Tell nobody, and save again once connected.
- `getCheckpoint` rejects with `INCOMPATIBLE` if the data has another `schema`. A `read(data, schema)` function next to it can convert old data.

The dealer in the [cards example](examples/cards/src/dealer.ts) shows all of this.

### Groups, polls and suggestions

```ts
await room.addToGroup("jury", player);
room.group("jury").send("open", { round: 1 });

const poll = await room.createPoll({ target: { group: "jury" }, prompt: "Who wins?", choices: ["Ada", "Bob"], durationMs: 60_000 });
const { counts } = await poll.close(); // Final. poll.results() asks for the counts so far.

const box = await room.createCollection({ prompt: "Ideas?", durationMs: 60_000, maxPerMember: 3 });
for await (const page of box.pages()) for (const { memberId, data } of page.items) show(memberId, data);

// Player page
player.onCollection((question) => showChoices(question, (choice) => question.submit(choice)));
```

`submit` resolves once the relay has stored the answer. It retries over a lost connection and still counts once. Answers are accepted while the host is away.

### React

`@connkit/react` keeps the connection outside of components, so rendering and remounting never create or leave a room.

```tsx
const connection = new Connection<HostRoom<Quiz>>();
void connection.open(() => app.host());

function Page() {
  const state = useConnection(connection);
  return state.phase === "open" ? <Lobby room={state.room} /> : <p>{state.phase}</p>;
}
function Lobby({ room }: { room: HostRoom<Quiz> }) {
  const { players, status } = useHost(room);
  return <p>{players.length} players, {status}</p>;
}
```

`useParticipant` does the same for a player page. `useSubscription` calls a function for each event while a component is mounted. Attach game logic inside `open` instead, where it misses nothing.

### Choose a code

`app.host({ code: "GALA" })` asks for that code instead of a random one, and rejects with `CODE_TAKEN` if another room has it. A managed service may demand an `accessKey` for that. Never put one into a page that others can load.

### Serve it

`connkit serve <folder>` serves an app: `index.html` is the host page and `join/index.html` the player page.

## Develop

| Command | Purpose |
| --- | --- |
| `pnpm check` | Build, type check and test everything. Also checks the protocol fixtures from Python 3. |
| `pnpm test:browser` | Play the examples in Chromium, with lost connections. First run `pnpm --filter @connkit/e2e exec playwright install chromium-headless-shell`. |
| `pnpm test:packages` | Install the packed packages in an empty folder and use them |

| Path | Contents |
| --- | --- |
| [`packages/protocol`](packages/protocol) | Wire format, validators, error registry and [fixtures](packages/protocol/fixtures) for other languages |
| [`packages/core`](packages/core) | Room state machine, codes, tickets and quotas, without any transport |
| [`packages/store-sqlite`](packages/store-sqlite) | Keeps rooms on disk |
| [`packages/transport`](packages/transport) | HTTP and WebSocket handling for servers |
| [`packages/sdk`](packages/sdk) | Client for host and player pages |
| [`packages/react`](packages/react) | React bindings |
| [`apps/local`](apps/local) | The `connkit` command: relay and static files |
| [`apps/docs`](apps/docs) | The website and documentation at [connkit.dev](https://connkit.dev) |
| [`examples`](examples) | Static example apps: a buzzer with fair rounds, cards, voting and suggestions. [Try them](https://examples.connkit.dev) |
| [`tests`](tests) | Cross-package, simulated network, browser and packaging tests |

## Design

- [Technical specification](docs/specification.md) covers the SDK, protocol, timing and recovery.
- [Audience collections](docs/audience.md) describes polls, submissions and batch reads.
- [Run it on a local network](docs/local-deployment.md) covers Wi-Fi, certificates and restarts.
- [Real device checklist](docs/real-device-checklist.md) lists what has to be tried on physical phones.
- [Implementation plan](docs/implementation-plan.md) defines milestones and release criteria.
- [Transport decision](docs/decisions/0001-transport.md) records why the relay uses `ws`, with a [reproducible comparison](prototypes/m0/README.md).
