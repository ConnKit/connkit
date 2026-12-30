# M0 transport comparison

Two throwaway relays run one buzzer application so the transport can be chosen from evidence. The outcome is recorded in [ADR 0001](../../docs/decisions/0001-transport.md). Nothing here is published, and M1 starts its packages afresh. The [fixtures](fixtures/buzzer.json) are meant to be carried forward.

## Run it

Requires Node 24 or later, pnpm and Python 3. The browser scenario also needs Linux with unprivileged user namespaces.

```sh
pnpm install
pnpm browsers   # once, downloads headless Chromium
pnpm m0         # everything below, about a minute
```

| Command | What it does | Output |
| --- | --- | --- |
| `pnpm check` | Type check, protocol and lifecycle tests, fixture check in Python | Terminal |
| `pnpm scenario` | Three Chromium processes and a plain WebSocket client play three rounds. One phone loses its network. | `results/scenario.json`, `results/traces/` |
| `pnpm faults` | Stale takeover, lost welcome, SDK defaults, credentials in URLs | `results/faults.json` |
| `pnpm measure` | Bundles, install size, single-file relay, startup, memory, latency. Installs dependencies from npm. `node src/tools/table.ts` prints the ADR table. | `results/measurements.json` |

To play by hand, run `pnpm build`, then `node src/serve.ts --adapter ws --static dist/ws --host 0.0.0.0 --port 4000`. Open `/host.html` on the laptop and `/player.html` on the phones. Use `--adapter colyseus --static dist/colyseus` for the other relay. This exposes an unencrypted prototype to the network, so use a trusted one.

## Layout

| Path | Responsibility |
| --- | --- |
| `fixtures/buzzer.json` | Ordered frames with fake clock times and deterministic IDs |
| `src/shared` | Envelope checks, routing, sequencing, HTTP discovery, clock and ID ports. Used unchanged by both. |
| `src/ws`, `src/colyseus` | The two relays. `translate.ts` is the server half of the Colyseus translation. |
| `src/client` | Browser adapters with one interface, and a Colyseus codec for clients without its SDK |
| `src/pages` | Static host and participant pages, identical for both |
| `src/tools` | Scenario, faults, measurements and the network simulation |

`src/tools/offline.sh` runs the scenario in a network namespace with loopback and one private address, so there is no internet to reach. Pages load from the private address because browsers grant localhost extra features that a LAN page lacks.

`src/tools/proxy.ts` imitates Wi-Fi loss by discarding bytes in both directions without closing anything. After recovery only new connections work.

Traces contain tickets and resume secrets from sessions that ended with the run.
