# ADR 0001 — Relay transport

Status: accepted for v1 · Decided 2026-12-30 · Milestone [M0](../implementation-plan.md#m0--validate-the-transport-decision)

## Decision

Build the relay on `ws` with JSON text frames, behind a small adapter. Do not depend on Colyseus.

Both prototypes pass the M0 scenario, so this is a choice of the smaller fit, not of the only one that works. ConnKit has to own identity, authority, tickets, resume and its envelope in either case. With `ws` that is all there is. With Colyseus the same logic sits on top of a second protocol, a second identity model and a second reconnection model, and three of its behaviors conflict with the [specification](../specification.md).

Revisit this if ConnKit adopts server-owned synchronized state, which is Colyseus' main strength and which ConnKit deliberately leaves to the host. Revisit it for the managed service only if running a cluster becomes the main constraint (see [Durable Objects](#managed-alternative-durable-objects)).

## What was compared

One buzzer, one set of static pages, one HTTP discovery contract and one routing module ran on both relays. Colyseus was used idiomatically: a custom `Room`, reserved seats, `allowReconnection`, its heartbeats, its SDK in the browser. Its schema state was turned off because the host owns state.

The [scenario](../../prototypes/m0/src/tools/scenario.ts) runs a host, two participants in separate Chromium processes and a plain WebSocket client. It checks relay timestamps and order, a private reply that only the winner receives, a silent network loss, a resume with the same identity, and that a press made offline never arrives. Recorded evidence is in [`prototypes/m0/results`](../../prototypes/m0/results), including [raw frames](../../prototypes/m0/results/traces). Reproduce it with the [prototype README](../../prototypes/m0/README.md).

## M0 gate

| Requirement | ws | Colyseus |
| --- | --- | --- |
| Static pages, no application code on the relay | Pass | Pass |
| Directed routing: private, broadcast, session isolation | Pass | Pass |
| Transport-independent fixtures | Pass. Every frame matches as JSON text. | Pass with translation. Every decoded frame matches, but `hello` has no equivalent. |
| Offline operation | Pass | Pass |
| Smallest implementation | Yes | No |

"Offline" means a Linux network namespace with no route out, plus a single-file relay started there without `node_modules`. It has not yet been tried on a venue network or a physical phone.

## Measurements

| | ws | Colyseus |
| --- | --- | --- |
| Browser client, minified (gzip) | 2.2 kB (1.1 kB) | 180.2 kB (57.7 kB) |
| Codec alone, without the Colyseus SDK | Not needed | 35.2 kB (13.2 kB) |
| Relay dependencies, installed | 1 package, 159.3 kB | 92 packages, 18.1 MB |
| Relay as one offline file, minified | 60.5 kB | 1.2 MB |
| Prototype lines: relay, translation, browser client | 192, 0, 36 | 123, 16, 50 |
| Median startup | 62 ms | 122 ms |
| Retained heap per room with its host | 7.64–7.65 KiB | 14.88–14.9 KiB |
| Retained heap per participant | 4.52–4.53 KiB | 4.25 KiB |
| Input to host over loopback, p50 | 0.239–0.243 ms | 0.261–0.276 ms |
| Input to host over loopback, p99 | 0.634–0.67 ms | 1.14–1.442 ms |
| Relay CPU for that load | 151–156 ms | 206–219 ms |
| Input payload on the wire | 67 B | 45 B |

QEMU Virtual CPU version 2.5+, 4 cores, 8 GiB, Linux 6.12.122+deb13-amd64, Node v26.15.1, ws 8.23.4, @colyseus/core 0.18.31, @colyseus/sdk 0.18.11. Ranges cover all trials.

Read these as a comparison on one small virtual machine, not as capacity. The load generator shared the machine. At venue scale the CPU, memory and latency differences would not decide anything. Client size, dependency count and protocol ownership do.

The Colyseus SDK total covers features ConnKit would not use. A client with a hand-written codec is much smaller, but it means maintaining an implementation of Colyseus' wire format. Its ESM bundle was measured as published, with no attempt to strip it.

## Translation Colyseus needs

| ConnKit v1 | Colyseus 0.18 | Consequence |
| --- | --- | --- |
| JSON text frames | Binary frames: opcode, MessagePack type, MessagePack payload | A plain WebSocket client needs a codec and a MessagePack library. |
| `hello` with a ticket in the first frame | `sessionId`, and on reconnect `reconnectionToken`, in the socket URL | Conflicts with keeping credentials out of query strings. |
| `welcome` | Binary `JOIN_ROOM`, which the client must acknowledge, then our `welcome` as a message | Two handshakes. |
| `op` plus envelope | Message type plus payload | Small and lossless, except that MessagePack also carries dates, binary and NaN, which must be refused. |
| Malformed input gets an `error` frame | Undecodable MessagePack closes the socket | Different client-visible behavior. |
| App ID and code | Room name and room ID | ConnKit keeps its own code index. Public matchmaking must be disabled, or clients can create rooms without a role. |

## Recovery

| Case | ws | Colyseus |
| --- | --- | --- |
| Same member returns while the relay still trusts the old socket | Fenced at once | Fenced at once, but only through an added resume route. On its own socket path it waited for the old connection to time out and failed after 30 s at specification heartbeats. |
| Relay accepts a resume but the client never receives the welcome | Seat kept. The old secret works until the client sends a frame. | Seat lost. `allowReconnection` refuses a client that never acknowledged its handshake. |
| Press while disconnected | Refused locally | The SDK queues up to 10 messages by default and delivered an old press after reconnecting. Must be configured off. |
| Silent network loss | The client needs its own liveness check | The same. The SDK reacts to the browser's `offline` event but had not noticed after 12 s without one. |
| Lifecycle deadlines under a fake clock | All of them | IDs, secrets and router timestamps only. Seat expiry and grace use Colyseus' own timers. |

The two rows about lost welcomes and queued presses matter most: one ejects a player on flaky Wi-Fi and the other breaks the buzzer's fairness rule. The queue is one setting. Avoiding the lost seat would mean replacing Colyseus' reconnection with our own identity and seat handling, which removes much of the reason to use it.

## Setup and operations

- **Setup** — `ws` is one package and one constructor. Colyseus needs core, schema, its WebSocket transport and Express, a `Server`, a room class, matchmaking lockdown and an install step that approves or skips the optional native MessagePack build.
- **Ownership** — With `ws` we own about 70 more lines of relay code: ticket binding, grace timers, heartbeats and fencing. These are the parts the specification is most particular about. Colyseus frees us from them only where its rules match ours.
- **Operation** — Both run as one process with no external service. Colyseus offers Redis-backed multi-process matchmaking. ConnKit's planned leases, epochs and fencing in PostgreSQL would still have to be built, so this saves little in M5. Its matchmaker is one per process.
- **Upgrades** — Colyseus' wire format would become part of ConnKit's compatibility promise to non-JavaScript clients.

[Audience collections](../audience.md) do not change the choice. They are correlated control operations with an explicit acknowledgment after commit, which map directly to v1 frames. Colyseus has request and response messages, but with its own IDs and status codes. Neither was prototyped here.

## Managed alternative: Durable Objects

Assessed from Cloudflare's documentation on 2026-12-30, not prototyped.

One object per room would give single ownership without building leases and fencing, which is the hardest part of M5. The routing module and fixtures should carry over, since they do not depend on Node or `ws`. Points against using it as the base:

- It is a separate runtime from the offline Node relay, so there would be two socket implementations to keep equivalent.
- An object has a [soft limit of 1,000 requests per second](https://developers.cloudflare.com/durable-objects/platform/limits/). The 5,000-phone vote over 2 s is about 2,500 per second, so the audience profile would need sharding from the start.
- [`setTimeout` prevents hibernation](https://developers.cloudflare.com/durable-objects/best-practices/websockets/), and hibernation discards memory. Heartbeats, grace timers and sequence numbers would need a different design to get the idle cost savings.
- [Clocks advance only after I/O](https://developers.cloudflare.com/workers/runtime-apis/performance/). Receipt stamps should be usable, but relay delay measurements would not mean the same thing.

Prototype it before M5 if cluster operation looks like the main cost.

## Resolve before freezing v1

The specification is incomplete or ambiguous in these places. The prototype's choice is a proposal for M1.

All are now settled. M1 and M2 recorded their answers under [Rules fixed in M1](../specification.md#rules-fixed-in-m1) and [Rules fixed in M2](../specification.md#rules-fixed-in-m2). Items 5 to 7 were implemented in M2. The age limit of item 8 has been enforced and tested since M1, and M2 added its metrics.

1. **Host messages.** The specification shows only participant-to-host `message` frames. The prototype sends `from: "host"`, `epoch` and `receivedAt` without `seq`, since gaps in a shared sequence would tell participants about traffic they cannot see.
2. **Rejection correlation.** `error` carries `requestId` but `send` does not define one. Make it optional on `send`.
3. **Forged metadata against additive fields.** The specification both rejects forged metadata and ignores unknown optional fields. The prototype refuses the relay-owned names `from`, `seq`, `epoch`, `receivedAt`, `estimatedSentAt` and `uncertaintyMs`, and ignores other extras. A new relay-owned field therefore needs a major version or a reserved prefix.
4. **Error registry.** The prototype needed `MALFORMED`, `UNKNOWN_OP`, `TOO_LARGE`, `FORBIDDEN` and `NOT_FOUND` in addition to the listed codes. A frame over the transport limit closes the socket with 1009 and gets no `error` frame, because the limit applies before parsing.
5. **Resume rotation.** Define when an old secret dies. The prototype keeps it until the first frame after `welcome`, so clients must send one immediately. Binding a socket also has to cancel every other unused ticket for that member, and so does removing the member.
6. **Client liveness.** Browsers expose neither WebSocket pings nor pongs. The SDK needs application pings with a deadline. The prototype uses 1 s and 3 s. The specification sets only the relay's side.
7. **Late input on a surviving connection.** Refusing to queue while disconnected does not cover the interval before the loss is noticed. TCP can deliver such a press late if the connection survives. The round rules have to handle this through receipt time and ordered markers in M2.
8. **Outgoing queue age.** `ws` reports queued bytes, not how old they are. The 2 s limit needs bookkeeping in the adapter. The prototype enforces only the 512 KiB limit and has no test for it.
9. **Event size.** The prototype measures 16 KiB on the JSON `data` value and allows 1 KiB for the envelope. Collection pages are larger but go only from relay to host, so the incoming limit can stay as it is.

## Limitations

- Chromium on Linux only. No Safari, Firefox, iOS, Android, access point or captive portal. The Wi-Fi loss is a proxy that discards traffic. Real phones are due at the M1 gate.
- Plain HTTP and WS. TLS was not exercised, and the prototype always returns `ws://` URLs.
- The plain client is written in Node. Python reads and checks the fixtures but does not open a socket.
- Relay timestamps are recorded and compared for order. Clock estimation, compensation, host transfer, checkpoints, groups, presence and collections belong to later milestones. A returning host goes straight to active.
- Rate limits and most quotas are absent. The prototypes must not be exposed publicly.
- Findings apply to the pinned versions and were partly read from the Colyseus 0.18 source. Later releases may differ.
