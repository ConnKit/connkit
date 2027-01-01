# ConnKit implementation plan

[Technical specification](specification.md) · [Audience collections](audience.md)

## Scope and repository boundary

Leave LGS operational. Build the platform in a new workspace when implementation starts. Use pnpm, Turborepo and TypeScript. Scope every npm package under `@connkit`. Publish `@connkit/sdk`, `@connkit/react`, `@connkit/protocol` and `@connkit/server` (local CLI). Keep implementation packages unpublished.

| Location | Responsibility |
| --- | --- |
| packages/protocol | Versioned envelopes, runtime validators, JSON fixtures, error registry |
| packages/core | Room state machine, authority checks, quotas, ordered dispatch, injected clock and storage ports |
| packages/sdk | Typed host and participant APIs, discovery, reconnect and clock |
| packages/react | Connection, room view and subscription hooks |
| packages/store-sqlite | Persistence for the local relay. The memory store is part of `packages/core`, whose tests need one. |
| apps/local | Open-source CLI, static assets, discovery and single relay |
| examples/buzzer, voting, cards, suggestions | Independent static apps with no server modules |
| packages/transport | Shared HTTP discovery and WebSocket handling for relays. Internal. |
| tests/conformance, faults, load | Cross-runtime fixtures, failure injection and reproducible traffic |

Keep dependency direction toward protocol and core. The SDK cannot import server packages. Local builds must install and run independently of the managed service.

## M0 — Validate the transport decision

1. Capture minimal hello, welcome, input, targeted response, broadcast and rejection fixtures. Define a fake monotonic clock and deterministic ID generator for tests.
2. Run the same three-browser buzzer scenario with a thin ws adapter and a custom Colyseus room. Include a plain WebSocket client, reconnect after Wi-Fi loss, authenticated private reply and relay timestamps. Record any required translation layer.
3. Compare client bundle size, setup steps, protocol ownership, LAN packaging, per-room overhead, recovery work and operational dependencies. Record hardware, versions, raw traces and rationale in an architecture decision record. Include Durable Objects as a managed alternative if operating a cluster becomes the main constraint.

**Gate** — Choose the smallest implementation satisfying static pages, directed routing, transport-independent fixtures and offline operation. The working assumption is ws. Document any incompatible requirements before freezing v1.

**Outcome** — `ws` with JSON text frames. See [ADR 0001](decisions/0001-transport.md) for evidence, limitations and the questions to settle in M1.

## M1 — Ship the first local vertical slice

| Change | Deliverable | Verification |
| --- | --- | --- |
| 1 | Workspace, strict TypeScript, CI, fixtures and protocol validators | Reject malformed frames and unsupported versions. Parse fixtures outside TypeScript. |
| 2 | Pure room reducer, code index, lifecycle timers and in-memory grants | Race two creates for one code. Expire and reuse it. Reject old tickets. |
| 3 | HTTP create/join, WebSocket hello, roster, role checks and message routing | Host plus two clients. Verify private payload isolation and accurate sender identity. |
| 4 | SDK, typed events, localized errors and unsubscribe semantics | Type tests reject wrong-direction events. Runtime tests handle invalid data. |
| 5 | Local CLI, static paths, QR join and minimal buzzer | Start offline on a laptop. Join from two real phones with no external assets. |

**Gate** — A new developer can run a static buzzer from a clean checkout using documented commands. Target five minutes after prerequisites. The relay contains no quiz imports. Include explicit socket and memory limits before exposing LAN mode.

**Status** — Changes 1–5 are implemented. Two real phones still have to join before the gate closes. Automated tests cover emulated phones only. M1 keeps grants in memory inside `packages/core`, until the store port arrives in M3. Idempotency keys for room creation are deferred to M4: a lost create response leaves a room that expires after 30 s.

## M2 — Make live interaction dependable

- Add heartbeat, grace periods, resume rotation, duplicate-socket fencing and cancellation on leave. Separate terminal and temporary failures. Test mobile sleep, tab restoration and repeated network changes.
- Implement clock sampling, estimator, epochs, scheduling and relay timing metadata. Add ordered time markers. Build a fake network supporting asymmetric paths, jitter, stalls and reconnects.
- Implement arrival and compensated policies in the buzzer example. Add round IDs, frozen baselines, bounded compensation, ties, late opening feedback and void-on-disconnect.
- Build voting with static pages and host-local counting. Run both apps simultaneously with identical codes under different app IDs.
- Instrument queue depth, drops, relay delay and per-client timing quality. Verify slow sockets cannot grow memory without bound.

**Gate** — Replay a saved input trace deterministically. Inject a delayed input that changes the winner before the marker. Verify an input after closure cannot change it. Show measured skew separately from estimated RTT. No queued buzz is replayed after reconnect.

**Status** — Implemented. The gate passes in simulation and in desktop Chromium, as [recorded](results/m2.md). Sleep and tab restoration still have to be tried on real phones, together with the open part of the M1 gate.

## M3 — Recover an event on a second device

1. Implement revisioned public snapshots and host-only checkpoints against memory and SQLite. Add migration and restart tests. Document when an acknowledgment implies disk persistence.
2. Implement grants, adoption, transfer, restore timeout, roster reconciliation and ready. Use compare-and-swap on owner epoch, generation and revision. Test concurrent adopters, lost acknowledgments and stale queued writes.
3. Add host-managed groups and the private card example. Test group revocation and verify participant captures contain no host secrets or other hands.
4. Add React bindings and test mount/unmount cycles. Publish a local deployment guide with Wi-Fi and certificate troubleshooting.

5. Prototype collections in memory and SQLite. Convert the M2 voting example to choice totals and add a free-text example using cursor pages. Test targeting, duplicate retries, close races and adoption against the [collection contract](audience.md). Capture host traffic with both input paths.

**Gate** — Disconnect host A mid-round, restore host B from the last committed checkpoint, keep phones connected, reject A on return and finish the event. Repeat after a server restart with reconnection. Demonstrate clear failure for an incompatible checkpoint.

**Status** — Implemented. The gate passes in simulation and in desktop Chromium, as [recorded](results/m3.md). A takeover with a second real laptop and real phones is still open.

## M4 — Managed private beta

- Support application settings, organization ownership, reserved codes and scoped access keys. Serve discovery over TLS.
- Enforce room and delivered-data caps. Support public applications, access key rotation and revocation, and audit records. Verify isolation between organizations and rooms before opening an anonymous sandbox.
- Show recorded usage by day and verify that sample invoices match known traffic. Payments are out of scope for the beta.
- Document customer-visible data retention and limitations.

**Gate** — Deploy two static apps on independent origins. Verify accounting isolation, concurrent same-code sessions, no private keys in bundles and bounded anonymous use. Restore a backup in staging.

**Status** — Implemented and deployed. The gate passes, as [recorded](results/m4.md), with headless Chromium in place of phones. Periods for keeping data and the limits of the beta are proposed, not decided.

## M5 — Multi-node operation

- Let a replacement relay resume rooms after a failure or an update. Test discovery while a room is moving.
- Test process failure, long pauses, lost storage access and stale routing. Verify that only one relay can accept actions for a room. Track room downtime and lost uncommitted actions.
- Exercise rolling upgrades and rollback with two adjacent SDK versions.

**Gate** — No overlapping accepted ownership in fault traces. Reconnect to a replacement node without re-entering codes. Demonstrate graceful shutdown and rollback. Publish measured recovery time and persistence boundaries.

**Status** — Done on 2027-01-01. The gate passes, as [recorded](results/m5.md). A running relay can take over named rooms that another process left in their shared store, with `Relay.restore`. Refusals say whether to retry, so that a server can add error codes, and `join` waits out a restart or a move without taking two seats, as [specified](specification.md#rules-fixed-in-m5). Both were tried with the SDK and the relay from before this change, each against the new other side. All rooms resumed without re-entering codes in nine managed service staging runs. The runs covered a killed process, a powered-off relay node and a paused process. Nine runs are too few to estimate p95 against the 30 s target. The [results](results/m5.md) also record an upgrade and rollback in staging, an upgrade from the single-node version, and recovery checks with Chrome on one iPhone. Android, the remaining real device checks, more phones during upgrades and many rooms at once still need testing. They stay open on the [roadmap](https://connkit.dev/docs/project/roadmap/) and the [checklist](real-device-checklist.md) and do not hold up the milestone.

**Done** — Published [recovery times and persistence limits](results/m5.md). A node death or restart preserves committed room data. Live messages in flight, unacknowledged writes and unused host transfer codes are lost, and per-address limits start anew. If all nodes go down, rooms can resume within their normal expiry when the service returns with its stored data intact. Restoring from backup loses running rooms.

## M6 — Free beta by invitation

Decided on 2027-01-01: the managed service stays free while it is a beta, and payments wait until everything else is feature-complete, in [M9](#m9--commercial-readiness).

- Let invited people sign up and sign in with GitHub or Google, and create and manage their own applications. The operator keeps the list of invitations.
- Delete applications and tenants for good, also after a backup was restored.
- Measure the cost per room-hour and delivered GiB, and set the limits of the beta from it.
- Publish terms, a privacy policy and the limits.

**Gate** — An invited person gets from the invitation to a running application without the operator, and somebody without one gets no account. Isolation between tenants holds for accounts and sessions. An account and its data can be deleted, and a restored backup does not bring them back. Limits hold without anybody being charged.

## M7 — Audience scale

1. Add the managed collection store and run identical concurrency tests across adapters. Verify expiry, failover, quota accounting and stale-owner rejection. Measure storage per response.
2. Add summary presence and disable unsolicited input in collection-only sessions. Test targeted delivery and host recovery with a partially consumed cursor.
3. Benchmark one owner before distributing a room. Test a 5,000-member synchronized vote, including browser rendering and host processing. If a single owner fails the target, identify the limiting CPU, network, memory or host workload. Prototype gateways only for measured relay bottlenecks. Partition tests must include incomplete input windows and gateway loss. Advertise validated limits per profile.

## M8 — More ways to connect

Decided on 2027-01-01. The three parts do not depend on each other.

1. **Binary frames.** Let apps send bytes as event data without base64. Agree on support when connecting, and specify what a recipient gets whose SDK is older. Choose the limits, and keep metering and egress caps exact. A compact encoding of all frames is a separate question, to be decided by measurements.
2. **HTTP polling.** A fallback for networks that block WebSockets. Keep the v1 frames, ordering, resume rules and queue limits. Specify how silence is detected and how requests reach the process that has the room. Measure the effect on latency and on the shared clock, and show a lower confidence where it applies.
3. **Raw TCP.** For devices and programs without a WebSocket library. Specify how frames are delimited, size limits before parsing, TLS, and how a client finds the port. Discovery stays on HTTP unless a client shows that it cannot.

Put each behind the transport adapter and leave room logic alone. WebSockets with JSON stay the default, and existing clients keep working unchanged.

**Gate** — The conformance and fault suites pass over every transport, also with participants on different ones in the same room. A client falls back to polling on a network that blocks WebSockets and keeps its seat. Older SDKs work next to new ones. Results state latency and overhead for each transport.

## M9 — Commercial readiness

Starts once M6 to M8 are done. Offer fixed monthly plans and event passes with hard limits, and never charge for exceeding one. Set prices from measured cost per room-hour and delivered GiB. Open sign-up to everyone. Add entitlement reconciliation, signed billing notifications, idempotent processing, spend alerts and cancellation handling. Test billing outages and duplicate notifications. Keep existing sessions alive through ordinary plan changes. Finalize package provenance, support procedures and service limits before charging.

**Gate** — Reconcile test invoices to usage fixtures, demonstrate a hard spend cap, complete a support recovery drill and obtain explicit approval for public pricing and launch.

## Verification matrix

These are proposed engineering targets for a declared test environment, not measured results. Store scenario definitions, seeds, commit, runtime, CPU, RAM, network limits and raw percentiles with each run.

| Scenario | Workload | Initial pass criterion |
| --- | --- | --- |
| Standard | 50 rooms × 40 phones, 1 input/s each, 2 broadcasts/s per room, 256 B payloads, 30 min | p99 ingress-to-enqueue below 10 ms excluding network, no unbounded queues |
| Venue burst | 100 phones press within 100 ms, 100 rounds | Each accepted ID scored once at most, deterministic decisions from trace |
| Clock | Symmetric 20–100 ms RTT with ±5 ms jitter and foreground clients | Simulated p95 scheduling error below 20 ms after warmup. Report physical device skew separately. |
| Biased network | 10 ms upstream, 90 ms downstream, then reverse | Expose error and degraded confidence. No guarantee of physical order. |
| Reconnection | Drop 25% of sockets for 15 s | Same IDs, no duplicate joins, no stale inputs |
| Adoption | Two simultaneous claims and late original host | Exactly one writer, no leaked checkpoint |
| Owner failure | Kill owner during active traffic | Target p95 resume within 30 s with healthy database and replacement capacity |
| Audience | Ramp to 1k, 2.5k, 5k. Submit one 128 B vote each over 2 s | Account for all accepted inputs, verify zero unsolicited response frames to host, record p99 submit acknowledgment and result-read latency and peak memory, report sustainable ceiling |
| Soak | Repeat create, join, expire and reuse for 8 h | No accumulating timers, stale slots or unbounded retained heap |

Run deterministic unit and protocol tests per change. Run browser integration on merge, fault and load suites before each beta, and real iOS Safari and Android Chrome checks before releases. The [real device checklist](real-device-checklist.md) tracks what is still open. Every milestone adds its own rows. Treat cross-room delivery, leaked credentials, double host authority or silently lost acknowledged checkpoints as release blockers.

## LGS migration pilot

Use LGS as a consumer after M3. No production cutover is required to prove the SDK.

| Existing code | Migration experiment |
| --- | --- |
| [Server wiring](https://github.com/ZekNikZ/live-game-system/blob/76e5682579db57d2125f0a0ef2401e081c571758/apps/server/src/index.ts) | Run the new relay separately. Keep legacy modules intact. |
| [Socket auth](https://github.com/ZekNikZ/live-game-system/blob/76e5682579db57d2125f0a0ef2401e081c571758/apps/server/src/modules/socketAuth.ts) | Map controller to authorized host and players/displays to participants. Verify display permissions separately. |
| [React provider](https://github.com/ZekNikZ/live-game-system/blob/76e5682579db57d2125f0a0ef2401e081c571758/packages/lib/socket.tsx) | Introduce an application adapter for presence, typed events and recovery. Keep notifications in LGS. |
| [Voting](https://github.com/ZekNikZ/live-game-system/blob/76e5682579db57d2125f0a0ef2401e081c571758/packages/module-voting/server.ts) | Compare host counting with ConnKit choice collections. Keep display updates in the host. Preserve durable result export in an application-owned service where required. |
| [QR controls](https://github.com/ZekNikZ/live-game-system/blob/76e5682579db57d2125f0a0ef2401e081c571758/apps/server/src/modules/socketQR.ts) | Publish QR visibility and placement as application display state. |

Pilot one test event behind a per-session transport flag. Compare final totals, private delivery, reconnect behavior and operator steps against a recorded legacy scenario. Never accept live votes through both systems simultaneously. Roll back by starting the next session on the legacy path. Do not retire server modules until parity and recovery are demonstrated.

## Decisions to revisit

- Before implementation, select repository location. Transport was [confirmed in M0](decisions/0001-transport.md).
- Before publishing, verify control of the npm organization.
- The relay is under AGPL-3.0-only and everything else under Apache-2.0. Decided on 2027-01-01, for now. Before code from others goes into the relay, a contributor agreement has to allow its use in the managed service.
- Before private beta, validate recovery credential UX, data retention, threat model and practical limits.
- Before audience launch, decide whether universal join routing or multiple regions are justified by pilots.
- There will be bindings for platforms other than the web, and applications without any web page. Decided on 2027-01-01. Which platforms come first, and in which milestone, is open.
