# ConnKit — Host-authoritative multiplayer platform

Proposed technical specification • Draft 2 • npm scope `@connkit`

[Implementation plan and release gates](implementation-plan.md)

## 1. Product contract

A developer publishes two static pages. One creates a room and runs the experience. The other accepts a code or QR link and sends inputs from phones. Both use the same framework-independent SDK. A new application requires no relay deployment. The developer can also host from a native client or trusted process.

The host decides who won, which inputs are valid, what to render, and what to save. The platform owns identity, admission, routing, ordering, connection health and recovery. It validates envelopes and limits payload size. Ordinary event data stays opaque. Opt-in collections expose only the fields required by their declared response policy. The host is trusted by the application. A malicious host can cheat. A participant can send arbitrary data, even with typed SDKs.

The initial workload is dozens of people in one venue. A separate audience profile targets thousands. Continuous physics, deterministic simulation, voice/video transport, exactly-once gameplay and automatic election of an arbitrary participant are outside scope.

| Capability | First delivery |
| --- | --- |
| Static frontends, app-scoped codes, private replies, broadcast, presence, resume, clock, local relay | M1–M2 |
| Host checkpoints, adoption, groups, public snapshot, React bindings | M3 |
| Managed apps, ephemeral custom codes, reservations, metering, optional sandbox | M4 |
| Multiple nodes, recovery and a free beta by invitation | M5–M6 |
| [Audience collections](audience.md), pull-based results and optional gateways | M3 prototype, M7 scale |
| Binary frames, HTTP polling, raw TCP | M8 |
| Paid plans, sign-up for everyone | M9 |

All numerical defaults below are proposed test inputs. Public limits and reliability commitments require measurements.

## 2. Developer contract

Install `@connkit/sdk` for framework-independent clients and optionally `@connkit/react` for React bindings. The endpoint defaults to the origin that served the page, which suits local use. It will default to the managed service once one exists.

```ts
import { createClient } from "@connkit/sdk";

type Quiz = {
  input: { buzz: { round: number; id: string } };
  output: { open: { round: number; at: number }; accepted: { id: string } };
};

const app = createClient<Quiz>({ appId: "quiz", endpoint: location.origin });
const room = await app.host({ maxPlayers: 48 });
room.on("buzz", (player, input, timing) => {
  // Application validates the round, deduplicates IDs and decides the winner.
  player.send("accepted", { id: input.id });
});
room.broadcast("open", { round: 1, at: room.clock.now() + 500 });
```

On the separate participant page, construct the same client and join with the displayed code.

```ts
const player = await app.join(code);
player.on("open", ({ round, at }) => {
  player.clock.at(at, () => enableButton(round));
});
function onPress(round: number) {
  player.send("buzz", { round, id: crypto.randomUUID() });
}
```

Production examples must handle late schedules and unsynchronized clocks. The SDK exposes those states explicitly. The example UUID helper requires a secure browser context. `player.nextInputId()` is the LAN-compatible replacement and uses a connection nonce and a counter.

| Surface | Semantics |
| --- | --- |
| app.host(options?), app.join(code), app.adopt(code, credential) | Resolve after welcome. Host creation activates the empty room. Adoption returns a restoring host. |
| room.code, sessionId, players, onJoin, onPresence, onLeave | Host reads initial roster from welcome. A resumed identity changes presence without a second join. |
| player.send, room.broadcast, room.group(name).send | Host targets a member, all participants or a host-managed group. No implicit host echo. |
| room.addToGroup, removeFromGroup, kick, close | Host only. Kick revokes resume rights. Fresh anonymous re-entry requires separate admission policy. |
| participant.send, leave, onHostChange | Inputs route only to the current active host. Explicit leave releases membership. |
| clock.now(), clock.at(), connection.stats | Shared by both roles. Expose synchronization health, clock epoch and cancellation. |
| checkpoint, getCheckpoint, setState, ready | Host-only writes and recovery. Participants can read only the public snapshot. |
| recoveryCode, transfer | Host only. Codes with which another device can adopt the room. |
| createPoll, createCollection, collections | Host only. Participants answer through `onCollection`. See [audience collections](audience.md). |

Listeners return unsubscribe functions. Closing disposes timers and callbacks. Ordinary sends return local enqueue status and can fail immediately with DISCONNECTED, PAUSED or BACKPRESSURE. They never imply remote execution. Durable operations return promises resolved by explicit acknowledgments. The React adapter subscribes to one SDK instance, survives effect remounts and never creates rooms during render.

## 3. Room identity and lifecycle

- Organization owns applications. Public app ID selects policy. Code lookup uses a unique pair of app ID and normalized code. Trim, uppercase and validate ASCII. Generate six random characters from an unambiguous alphabet, retry collisions atomically. Custom codes use 4–16 allowed ASCII letters or digits.
- Every allocation creates a fresh opaque session ID. Credentials, state, group membership and counters bind to it. Never resume by code alone. Old expiry jobs conditionally delete only their own session.
- An optional reservation protects a code across sessions. Only an authorized owner can start that reserved room. Expiry frees active capacity and deletes temporary state while preserving the reservation.
- A participant ID survives transport changes. A connection ID identifies one socket. Host generation changes on transfer or adoption. Owner epoch changes when a relay takes ownership. Clock epoch changes if the time base resets.

| From | Trigger | Result |
| --- | --- | --- |
| Absent | Successful allocation | Pending for 30 s. Only the creator can activate. |
| Pending | Host authenticates | Active. Publish joinability. |
| Active | Host disconnect or missed heartbeat deadline | Suspended. Keep participants connected and reject live gameplay except submissions to existing collections. |
| Suspended | Valid current host resumes or authorized adopter wins | Restoring. Return roster and checkpoint metadata. |
| Active | Host approves transfer | Freeze inputs, commit final checkpoint and atomically switch generation. Enter restoring. |
| Restoring | Host calls ready after resync | Active. Publish new snapshot before accepting inputs. |
| Restoring | Restore connection lost or timeout | Suspended with original recovery deadline. Never resurrect prior credentials. |
| Any live state | Explicit authorized close or expiry | Terminal. Notify sockets, revoke credentials and clean up. |

Use relay-side heartbeats every 10 s with a 30 s liveness deadline. A healthy idle host keeps a room alive. Default suspension TTL is 15 minutes, configurable within policy. A failed adoption cannot extend it. A planned transfer starts its own recovery deadline. Participants have a 90 s reconnect grace period while active. During suspension retain already connected clients and allow valid resumes, reject new joins. Presence distinguishes online, disconnected and departed. Capacity counts disconnected seats until grace expires.

## 4. Transport and protocol v1

Use TypeScript on Node.js with standard WebSockets and JSON text frames. Start with ws behind a small adapter. Use HTTP for discovery and ticket issuance. Browsers, mobile runtimes and future engines need only HTTP, WebSocket, JSON and a monotonic clock. Keep published fixtures independent of TypeScript. Colyseus was evaluated against the same fixtures and not adopted. See [ADR 0001](decisions/0001-transport.md), which also lists protocol details to settle before v1 is frozen.

| HTTP operation | Request | Success |
| --- | --- | --- |
| POST /v1/apps/{app}/rooms | options, idempotency key, optional authorization | sessionId, code, relay URL, creator ticket |
| POST /v1/apps/{app}/joins | code, idempotency key, optional admission proof | sessionId, relay URL, participant ticket |
| POST /v1/sessions/{id}/resume | resume credential | current URL and replacement ticket |
| POST /v1/apps/{app}/adoptions | code, recovery or transfer code, claim secret | single-use claim ticket. Recheck authority at claim. |

A host asks for a transfer code over its socket. Scope idempotency keys to a caller and operation. A retry returns the same allocation with a fresh ticket only after validating the original caller. Never return credentials from a public code lookup.

Connect to the returned endpoint over WSS. Send hello within five seconds. Keep credentials out of query strings. Bind one socket to one session. Example frames, abbreviated IDs shown.

```json
{"v":1,"op":"hello","ticket":"opaque-ticket"}
{"v":1,"op":"welcome","session":"s1","role":"participant","id":"p7","generation":3,"epoch":2,"clockEpoch":"c2","resume":"opaque-secret","status":"active"}
{"v":1,"op":"send","event":"buzz","data":{"round":4,"id":"p7-8"}}
{"v":1,"op":"message","from":"p7","event":"buzz","data":{"round":4,"id":"p7-8"},"epoch":2,"seq":91,"receivedAt":24005,"estimatedSentAt":23982,"uncertaintyMs":10}
{"v":1,"op":"send","to":{"member":"p7"},"event":"accepted","data":{"id":"p7-8"}}
{"v":1,"op":"message","from":"host","event":"accepted","data":{"id":"p7-8"},"epoch":2,"receivedAt":24011}
{"v":1,"op":"presence","member":"p7","state":"online"}
{"v":1,"op":"error","requestId":"r9","code":"STALE_HOST","retryable":false}
```

- The relay derives sender, role and session from the binding. Reject participant targets and forged metadata. Host targets exactly one of member, group or all. Validate membership within the session before dispatch.
- Separate platform operations from application event names. For an ordered time marker, the host sends mark with requestId, clockEpoch and deadline in relay milliseconds. The owner emits marked with the last accepted sequence after processing all inputs received through that deadline. Use the same serial dispatch queue and reject stale epochs. Control frames include presence, hostStatus, group, kick, close, ping, pong, state, checkpoint, ready, ack and error. Mutations carry requestId. Reject unsupported major versions and unknown operations. Ignore optional additive fields.
- Enforce frame limits before parsing, validate shapes at runtime and disable compression initially. Proposed limits are 16 KiB per event, 64 bytes per event name, 256 KiB per snapshot, 20 inputs/s per participant with burst 40. Apply aggregate byte and fan-out budgets as well.
- One room owner serializes accepted inputs and assigns sequence numbers per owner epoch. Standard rooms preserve receipt order on a healthy connection. No replay after reconnect. A queued frame may be lost. Use application action IDs and acknowledgments for important actions. Never automatically resend a buzz.
- Bound each outgoing queue by bytes and age. Coalesce replaceable snapshots only. Disconnect a slow consumer at 512 KiB or 2 s backlog and require resync. Signal host congestion and pause admission before exhausting memory.
- Retry temporary failures with jittered exponential delays from 250 ms to 8 s. Refresh endpoint on owner change. Stop on a refusal that is [not retryable](#rules-fixed-in-m5), such as EXPIRED, KICKED, STALE_HOST, INVALID_CREDENTIAL or VERSION_UNSUPPORTED. Surface FULL, RATE_LIMITED and HOST_AWAY with retry hints. Never silently replace a failed host resume with participant access.

### Rules fixed in M1

These settle questions raised by [ADR 0001](decisions/0001-transport.md#resolve-before-freezing-v1). The [fixtures](../packages/protocol/fixtures) are normative where they cover a case.

- The host member ID is `host`. A participant ID is never reused within a session.
- Only messages to the host carry `seq`. A gap in a sequence visible to participants would reveal traffic they cannot see.
- `requestId` is optional on `send` and required on `leave`, `kick` and `close`. Rejections echo it. Success is an `ack` for the operations that require it.
- A client `send` containing `from`, `seq`, `epoch`, `receivedAt`, `estimatedSentAt` or `uncertaintyMs` is refused with FORBIDDEN. Other unknown fields are ignored. A future relay-owned field needs a new major version, or must be refused from the release that adds it.
- Clients ignore unknown operations from the relay.
- The event limit applies to the UTF-8 size of `data` as compact JSON. The incoming frame limit is 17 KiB. A larger frame closes the socket with code 1009 and gets no `error` frame, since the limit applies before parsing.
- Malformed or binary frames get MALFORMED. The socket stays open if it has already said hello and closes otherwise.
- For a deliberate disconnect the relay sends an `error` frame and closes with code 4000 and the error code as the reason. A requested `leave` or `close` ends with code 1000.
- The [error registry](../packages/protocol/src/errors.ts) lists every code. A client treats an unknown one as a general failure and trusts its `retryable` flag.
- `relayUrl` may be relative to the discovery endpoint. The client then derives ws or wss from the endpoint and refuses to go from https to ws. A relay may return `joinOrigin`, the origin participants should use when it differs from the host's.

### Rules fixed in M2

[`recovery.json`](../packages/protocol/fixtures/recovery.json) is normative where it covers a case. [Results and limitations](results/m2.md) are recorded separately.

**Resume**

- `welcome` carries `resume`, a secret for `POST /v1/sessions/{id}/resume` with body `{"credential": "…"}`. The answer is a new ticket. An unknown or ended session gives EXPIRED, or [CLOSED](#rules-fixed-in-m5) if its host ended it, and a wrong secret INVALID_CREDENTIAL.
- Each welcome brings a new secret. The one used to get there keeps working until the client's next frame, so a lost welcome costs nothing. Clients must send a frame, normally `ping`, right after `welcome`.
- A member has one unused ticket at a time. Tickets from a secret that has been replaced are refused. A refused ticket is temporary for a client. Only a refused secret is final.
- A second socket for a member replaces the first at once, even if that one still looks alive. The old one gets REPLACED, which is terminal, so two tabs cannot take a seat from each other in turns.
- Leaving, being kicked and the end of the room revoke secrets and tickets and cancel timers. A client that wants to leave while disconnected resumes briefly to say so, and [repeats it until it is confirmed](#rules-fixed-in-m5).

**Presence and suspension**

- `presence` states are `online`, `disconnected` and `departed`. `online` can repeat without `disconnected` in between. The member then has a new socket and may have missed messages. The host's `roster` lists `{member, state}`, and since M3 `groups`.
- `hostStatus` tells participants `active` or `suspended`, and `active` can repeat for the same reason. While suspended, inputs and joins get HOST_AWAY. A message to a disconnected member gets MEMBER_AWAY.
- Grace periods do not run out while the host is away. They start again, in full, when a host is ready. Replacing a host that was still connected changes nothing for them.
- A participant's `leave` and a host's `close` are exempt from the rate limit.
- The relay drops a socket that has been silent for 30 s. It sends WebSocket pings, which every client library answers by itself. The SDK pings every 2 s and treats 4 s without any frame as a lost connection.

**Time**

- `welcome.at` is relay time, a first rough reading. The SDK's pings double as clock samples, so it samples more often than the 10 s in section 5.
- The SDK's stated uncertainty is half the round trip of the slowest of the three samples used. That bounds the error from unequal paths.
- Inputs to the host always carry `estimatedSentAt` and `uncertaintyMs`, which are null until the relay has three round trips from the sender's current socket. A host reads all baselines with `timing`.
- `mark` is answered by `marked` once the relay's clock is past `deadline`. Inputs are stamped when they are dispatched, so every input after `marked` has `receivedAt` above `deadline`. Inputs before it may as well, so a host still compares the times. A deadline may be at most 60 s ahead, with 16 waiting. Markers end with the host's socket. Another clock epoch gives STALE_CLOCK.
- An input that waited in a stalled connection counts from when the relay read it, not from when it was pressed.

### Rules fixed in M3

[`adoption.json`](../packages/protocol/fixtures/adoption.json) and [`collections.json`](../packages/protocol/fixtures/collections.json) are normative where they cover a case. [Results and limitations](results/m3.md) are recorded separately, and rules for collections [with their contract](audience.md#rules-fixed-in-m3).

**Status**

- Only a new room is `active` at once. A host that returns, replaces its own socket or adopts is `restoring` until it sends `ready`. The SDK does that by itself after a reconnect if the page was ready before, since the page still has its memory.
- Participants only ever see `active` and `suspended`. `active` can repeat.
- After 2 min in `restoring` the room is `suspended`, even if its host is still connected. That host may still become ready. Until then another device may adopt.
- The recovery deadline is set when a room stops being active, 15 min ahead. Failed adoptions and restarts do not move it. A room that was active when the relay died gets a full one. A host that got in just before the deadline still has its 2 min to become ready, unless the relay restarts meanwhile.

**Checkpoints and public state**

- A host sends `checkpoint` or `state` with the revision it replaces, 0 for the first, and its application's `schema` number. A different stored revision gives CONFLICT and changes nothing. The relay adds generation and time.
- `ack` follows the commit. `welcome.durability` tells the host what that is worth:

| `durability` | An acknowledged write survives |
| --- | --- |
| `memory` | Loss of the host device. Not the end of the relay process. |
| `disk` | That too, and a crash of the machine as far as its drive keeps what it reported as flushed. SQLite runs in WAL mode with `synchronous=FULL`. |

- Durable operations are not acknowledged if the commit fails. The host gets NOT_SAVED, and the relay keeps what it had. `ready`, `leave`, `close` and lost connections take effect anyway, and the relay stores them once it can.
- A host's `welcome` names the stored revision. It asks for the data with `load`. Participants get `state` with their welcome and after each change. No frame to a participant mentions a checkpoint.
- A checkpoint may have 256 KiB, public state 32 KiB. Frames of that size are accepted only on the endpoint in a host's `relayUrl`, which refuses participants.
- The SDK compares `schema` with that of the page. Unless the page brings a `read` function that accepts the old data, `getCheckpoint` rejects with INCOMPATIBLE. `ready` then rejects with NOT_RESTORED unless the page explicitly restarts.

**Adoption**

- The proof is a *recovery code*, which a host opts into and can replace or revoke, or a *transfer code*. Both have 16 letters and digits, about 77 bits. Case, spaces and dashes do not matter.
- A recovery code works while the room is suspended and gets HOST_ACTIVE otherwise, which is worth retrying. It stays valid across adoptions.
- `transfer` pauses the room before it returns a code. The host can still write a final checkpoint. The code works once within 5 min. `ready` cancels it, and so does a restart of the relay or a move of the room to another one.
- The claimant invents a secret of at least 32 characters, `claim`. The same claim gets another ticket after a lost answer, even if it has already won. The ticket is bound to the generation it was issued in, and proof, generation and status are checked again when it is used. Of several claimants the first to say hello wins, and the rest get STALE_HOST.
- Winning raises the generation, and the former host's socket and secrets get STALE_HOST from then on, also after a restart. It is terminal. The SDK reports it once instead of creating a new room.
- Every time a relay takes a room from its store, when it starts or later, it raises the room's epoch, resets `seq` and begins a new clock epoch. The store refuses writes with an old epoch or generation, so an overtaken process or host cannot write even if it still runs.

**Groups**

- `group` adds or removes one member. After its `ack` nothing sent to the group reaches a removed member. Membership survives reconnects, takeovers and restarts and ends with the membership of the room. A member may be in 16 groups.
- A message to an empty group is no error.

**Restart**

- With a disk store an orderly stop closes sockets with code 1012 and keeps the rooms. With memory it ends them.
- The store has SHA-256 digests of resume secrets and codes, not the secrets. Snapshots, answers and group names are stored as they are, and the file is readable only by its owner. Everything about a room is deleted when it ends.

### Rules fixed in M4

[Results and limitations](results/m4.md) are recorded separately.

**Creating a room**

- `POST /v1/apps/{app}/rooms` takes `maxPlayers`, `key` and `code`, all optional. The SDK always sends a `key`, a new secret of at least 32 characters. After a lost answer the same key gets another ticket for the same room, until the host's first frame after its welcome, also if the service was restarted meanwhile. After that it is refused. It never creates a second room.
- `code` asks for a code of 4 to 16 letters and digits. If another room of the application has it, the answer is CODE_TAKEN.
- An access key goes into the `Authorization` header as `Bearer ck_…`. It is needed for reserved codes, and for creating rooms at all if the application says so. It must never be in a page that others can load.
- LIMIT_REACHED means that an allowance of the application is used up. It is terminal, and also ends rooms that are running when the monthly allowance for delivered bytes is. RATE_LIMITED is about one client or address and worth retrying later. So is TOO_MANY_ROOMS, for an address that has opened too many rooms without an access key. FORBIDDEN is a matter of settings: origin, closed creation, a reserved code.

**Durability with a database**

- The relay decides in memory and commits in the background, one batch per room at a time. Changes made meanwhile go into the next batch together.
- Nobody hears of a decision before it is stored. A frame that depends on a write waits for its commit, and so do later frames of that connection that report state. Live messages do not wait for the database unless something for the same connection already does, since order is kept.
- A new member of a group gets messages to it once the membership is stored. The end of a room is confirmed once it is deleted.
- After 5 s without a commit, durable operations get NOT_SAVED and connections that wait are closed. Their clients resume. What cannot be refused, such as a player leaving, is stored later, and nobody is told before.
- `welcome.durability` is `disk`.
- Each batch names the epoch and the number of the batch before it. A repeated batch is recognized, and one from an overtaken process changes nothing.

**Ownership**

- One process at a time serves a room. Rooms may move between processes that share a store.
- A relay must stop accepting frames for a room when it loses ownership. This also applies when a suspended process returns. A replacement must establish ownership before it serves the room and must raise the room's epoch when it takes over.
- A relay takes rooms from its store when it starts, and can be told to restore named rooms while it serves others. Either way members, groups, resume secrets, snapshots and collections stay, and the deadline for a missing host stays where it was. A room that was active gets the full time.
- Restoring a room that the relay serves already changes nothing. A room whose deadline has passed is removed. The limit on rooms does not apply to restored ones. If another room there has the same code, that one keeps it: members of the restored room still resume, but nobody can join or take it over by code.
- Resuming at a relay that does not have the room gives EXPIRED, which is final, and joining there gives NOT_FOUND. Whoever moves rooms has to hold such requests back, or [refuse them as retryable](#rules-fixed-in-m5), until the room has arrived.

**Bytes that arrive** (added after M5)

- Each member also has an allowance for the bytes of its frames, kept across reconnects like the one for their number. A frame beyond it gets RATE_LIMITED, costs nothing, and is neither stored nor passed on. `ping`, `leave` and `close` are exempt.
- A refused frame has used the network already. So the relay counts everything that arrives on a socket, and stops reading from it while that is more than four times the rate. TCP then makes the sender wait. The gap between the two lets an app that sends too much hear RATE_LIMITED, which released clients know, instead of only getting slower.
- Disconnecting instead would invite the client to come back with empty buffers, and would take an honest app's connection away. Pausing keeps both bounded.
- Defaults are 1 MiB/s with a burst of 4 MiB for a host and 64 KiB/s with a burst of 512 KiB for a participant. A burst has to hold several of the largest frames in a row: 15 checkpoints, or 30 events. The rates allow 30 full states per second, and twenty events of 3 KiB. They are estimates from these uses, not results of a load test.
- The allowance is for each participant and not for the room, since one could otherwise use up what the others need.
- This bounds one member. It does not bound an address that takes many seats, opens many rooms or connects again and again. That needs limits per address in front of the relay.
- These allowances, and every limit that is not a size of the protocol, are settings of a relay. Clients follow the refusals and do not know the numbers.

**Limits and tenants**

- An application belongs to one organization and starts closed. Its *plan* is a hard limit that the operator sets. Its *policy* is set by the owner and can only lower that.
- The limits on rooms hold for any number of simultaneous requests. Delivered bytes count as soon as a frame is queued for delivery, even if the client then disappears. Bytes already queued may take usage over the monthly limit. Usage belongs to the UTC day in which it happens.
- If usage cannot be recorded for 10 min, no new rooms are created. Running ones go on.
- An application or key of someone else answers like one that does not exist.

### Rules fixed in M5

[`refusals.json`](../packages/protocol/fixtures/refusals.json) and [`joins.json`](../packages/protocol/fixtures/joins.json) are normative where they cover a case. Everything here adds optional fields to v1, so it needs no new major version.

**Refusals over HTTP**

- An HTTP answer that is not a success has the body `{"code": "…", "retryable": true}`. `code` consists of up to 64 upper-case letters, digits and underscores, and starts with a letter. The status is for intermediaries and logs. Clients go by the body.
- `retryable` is about the same request, unchanged. True means that it can succeed later. False means that it cannot, so the client stops and tells the person.
- The flag decides, whatever the client knows about the code. A relay may send EXPIRED as retryable while a room is on its way to it.

| Body | Meaning for the client |
| --- | --- |
| Known code with `retryable` | As the flag says |
| Known code without it, from a relay before M5 | As the [error registry](../packages/protocol/src/errors.ts) says |
| Unknown code with `retryable` | A general failure, INTERNAL in the SDK, that is retryable or not as the flag says |
| Unknown code without it, or anything that is not such a body | Nothing is known about the request. Retryable, as if the relay had not been reached. |

- A `retryable` that is not a boolean counts as absent.
- A relay may introduce new codes, retryable or final. Clients from before M5 ignore the flag and go by the code. They take one that they do not know for a relay that cannot be reached, and go on trying. So while such clients are in use, a new final code leaves them reconnecting, and a known code with an unusual flag has its usual meaning for them.

**Refusals over a socket**

- `error` frames have always carried `retryable`. A refused `hello` is judged by it in the same way, with one exception: INVALID_CREDENTIAL is about the ticket there. The client asks for another one, and only the answer to that decides.
- A close reason has no flag and means what the registry says.
- On a connection that has been welcomed, `retryable` is about one message and never ends the membership. Only the known final codes do. After any other close the client resumes, and the HTTP answer decides.

**Coming back**

- A client that resumes repeats the request after a retryable refusal, with the delays above and for as long as the page is open. A final one ends the membership, and the client forgets its secret. An answer that makes no sense, such as a login page with status 200, is not a refusal and ends nothing.
- A resume for a room that its host ended gets CLOSED with status 410, which is final like EXPIRED. The relay remembers the session IDs of the last 256 such rooms, in memory and nothing else about them. Beyond that, after a restart, and for rooms that ended in any other way it says EXPIRED. Clients must accept both.
- The relay cannot tell then whether the credential was ever good, so whoever knows the session ID, such as a member who was kicked, learns that the host ended the room. Session IDs are random and go only to those who were given a ticket. While the room runs, a wrong credential gets what it always did.
- Creating and adopting are repeated up to three times if the relay cannot be reached or gives an INTERNAL or unknown retryable code. Other retryable codes, such as HOST_ACTIVE, go to the application. The client keeps its claim until a final refusal, because the claim may have won.

**Ending a room or leaving it**

- A client that sends `close` or `leave` keeps the connection and waits for the confirmation. Without one it resumes and sends the request again. Repeating is harmless: a room ends once, and a seat is given up once.
- Each of these confirms it:
  - `ack` with the `requestId` of the request.
  - A close reason or an `error` frame before the welcome that is final, such as CLOSED, KICKED or STALE_HOST. The exception is INVALID_CREDENTIAL before the welcome. It is about the ticket, so the client asks for another one.
  - A final refusal to resume, such as CLOSED or EXPIRED after a room has ended, or INVALID_CREDENTIAL after a seat was given up. STALE_HOST means that another device runs the room, which is not this client's to end any more.
- A lost connection confirms nothing, whatever was sent before. Nor does close code 1012, with which a relay stops that keeps its rooms. It may not have read the request, or not have stored the end.
- The `ack` to `close` follows the removal of the room from the store. If a store refuses that, the relay confirms the end anyway and tries the removal again while it runs.
- The SDK does this in the background for up to 60 s, waiting up to 5 s for each answer. After that, or if the page goes away first, the room or seat ends with its grace period.

**Joining**

- `POST /v1/apps/{app}/joins` takes an optional `key`, a new secret of 32 to 128 characters that the client makes up. The same key gets another ticket for the same seat until the client's first frame after its welcome, also while the host is away or after a restart with a disk store. After that it stands for somebody new. If the host kicks the member before that frame, the key gives KICKED, so that no client undoes it by trying again. A relay remembers the last 32 of these per room, in memory.
- The key is also the first secret for `resume`. A client that has been given a `sessionId` uses that first. It posts the code again only after EXPIRED, CLOSED or INVALID_CREDENTIAL, which mean that it is not in the room.
- A join that gets NOT_FOUND after the same seat got a ticket or HOST_AWAY reports CLOSED, because the code was right and the room has ended since. This includes a later call for that seat. Nothing else proves the code: INTERNAL, BUSY, RATE_LIMITED and an unreachable relay say nothing about it, and FULL from a relay before M5 can be about sockets.
- A relay that knows about keys answers with `keyed: true`. One from before M5 ignores the key. After such an answer the client must not repeat a join whose socket failed, unless the ticket was refused with INVALID_CREDENTIAL, because the host may see it already.
- A seat is given up when its ticket runs out unused, with a key as without.
- FULL as the answer to a join means that the room is full. It ends the join at once, with or without the flag. The flag is true, since a seat can become free and a button to try again makes sense, but nobody knows when.
- BUSY as the answer to creating or joining means that the relay has no socket to promise. That passes within seconds, as unused tickets run out, so a join is repeated. It is a code of its own because both cases are retryable and only one is worth waiting for.
- A relay from before M5 answers FULL in both cases, without a flag. A join then fails at once, as it did before. Clients from before M5 do not know BUSY and report that the relay cannot be reached, which is retryable too.
- A socket closed with the reason FULL is always about a busy relay, and a join is repeated as after any failed socket.
- The SDK's `join` repeats other retryable refusals, such as HOST_AWAY, and lost answers with jittered exponential backoff capped at 3 s, for at most 30 s in total. Each wait is chosen between half the current backoff and its full value, shortened if necessary to leave 2.5 s for the last attempt. Then it rejects with the last reason, which keeps its retry hint. Calling `join` again on the same client after a failure asks for the same seat.

## 5. Time and fairness

Use monotonic milliseconds relative to a relay clock epoch. Each peer exchanges four timestamps. Given client send t1, relay receive t2, relay reply t3 and client receive t4, estimate network RTT as (t4 − t1) − (t3 − t2) and relay offset as ((t2 − t1) + (t3 − t4)) / 2. See [RFC 5905, section 8](https://www.rfc-editor.org/rfc/rfc5905.html#section-8).

Take eight startup samples. Discard negative or stale results. Use median offset of the lowest-delay three samples in a rolling window, report RTT, jitter, sample age and estimated uncertainty. Refresh every 10 s with jitter. Mark unsynchronized after 30 s without a usable sample, on foreground resume or clock epoch change. Cancel old schedules on epoch change. Recompute remaining delay when timers fire. Report lateness to the caller. Browser rendering and input dispatch introduce additional error.

For compensation the relay initiates its own probes and measures elapsed time without trusting client timestamps. Maintain a rolling low-delay baseline per connection. Expose nullable estimates to the host. The relay never selects winners.

1. Host announces a future opening in shared room time, initially 500 ms ahead. Each device enables locally at the deadline. Late or unsynchronized devices show a warning. The app decides whether to restart the round.
2. Freeze per-player baseline estimates before the round. Reject stale rounds, duplicate actions and inputs received before opening. Rank by relay receipt by default.
3. Optional compensated mode subtracts half the frozen RTT capped at 75 ms. Clamp estimated presses to the opening instant. Use one policy for all entrants. If baselines are missing, use arrival order for the whole round or recalibrate first.
4. Collect candidates for at least the compensation cap after the first relay receipt, initially 100 ms. For deterministic closure use an ordered relay time marker on the same input stream after the deadline. A host-local timer alone cannot prove all earlier inputs arrived. Break ties by sequence or declare a tie within application tolerance.
5. On interruption or clock change void the unsettled round. Preserve finalized winners in checkpoints.

RTT/2 assumes symmetric paths. Unequal routes, delayed replies and client manipulation can bias results. Report observed arrival and estimated timing separately. Never claim physical press order. Competitive venues should test wired/LAN options and define tie rules.

## 6. Recovery and durable state

Store public snapshots separately from private host checkpoints. Each record includes session, kind, revision, host generation, application schema version, saved time and opaque JSON. Replace atomically with expected revision. Serialize checkpoint writes with authority changes. Acknowledge only after the configured store commits. Advertise memory-only durability explicitly. Use SQLite for persistent LAN mode.

Issue a separate revocable recovery credential to the creator on opt-in. An operator can provision it on a second device through a single-use grant. The participant QR must never contain recovery authority. No automatic promotion. An active host must approve a transfer unless an explicit privileged takeover policy is enabled.

At claim, atomically check deadline, credential, current generation, owner epoch and permitted status. Consume the grant, increment generation, invalidate old host credentials and freeze routing. Reject stale sockets on every privileged operation, including queued writes. Return the last committed checkpoint and current roster to the winner only. A duplicate request must be recoverable by the same claimant after a lost response. The new host validates schema, reconciles absent players, rebuilds public state and calls ready. With incompatible or absent state, require explicit restart or close. Never silently initialize a fresh game.

Recovery can lose actions since the last checkpoint. For consequential results commit before broadcasting confirmation. Store remaining durations or explicit pause policy instead of persisting process-local clock readings. On expiry remove secrets and snapshots promptly and document backup retention before public launch.

## 7. Deployment and ownership

| Component | Local / open source | Managed service |
| --- | --- | --- |
| SDK, React adapter, protocol, fixtures | Same artifacts | Same artifacts |
| HTTP discovery and relay | One process, optional static directory | Connect over the internet, with app assets served separately |
| Metadata and snapshots | Memory or SQLite | Confirmed durable state survives a restart |
| Administration | CLI and local metrics | Application settings, quotas and usage |

For LAN, serve host and participant assets at separate paths on the same origin as discovery. Derive the socket scheme from the page. Print a reachable LAN URL and participant QR. Bind externally only by explicit configuration. Ship assets locally with no cloud dependency. Test access point isolation, device permissions, captive portals and WAN loss. Use trusted HTTPS/WSS for sensitive deployments. Plain HTTP on an isolated test LAN exposes credentials and limits browser features. Never downgrade cloud connections automatically.

### Room ownership and recovery

Room codes are unique within an application. Access to a reserved code requires authorization. Resume credentials apply only to their own room and member. A grant is valid only for its intended purpose and generation, and expires if unused. See [Recovery and durable state](#6-recovery-and-durable-state) for snapshot requirements.

Direct all sockets in a standard room to its owner. Only one relay may accept actions for a room. When ownership cannot be established, pause the room. Verify that this holds through clock drift, delays and process suspension. A host can take over through the current owner or wait for a replacement to take ownership.

On owner loss, clients rediscover and reconnect. Membership and groups are restored from durable state, and the clock starts a new epoch. The host republishes snapshots before ready. Pending inputs are dropped. During updates, existing rooms can move and resync. New joins can be delayed when discovery is unavailable.

### Audience profile

Use [audience collections](audience.md) for votes and buffered inputs. The host pulls results on demand. Keep ordinary live messages available for low-volume interactions. Benchmark one owner first. For thousands, offer summary presence, bounded input batches with original identity and timing, and fan-out of one shared encoded payload. At 5,000 participants a 1 KiB broadcast costs about 4.9 MiB of payload. Ten broadcasts per second approach 49 MiB/s before overhead. Budget by delivered bytes and monitor host processing time.

Only add gateways if measurements justify them. Gateways authenticate sockets, apply limits and fan out once per local subscriber. A coordinator sequences routed inputs and owns the host connection. Gateway delay changes arrival fairness. Disable compensated ranking across gateways until clocks, ordering and completion markers are validated. A partitioned gateway must stop accepting events and resync clients. ConnKit can count declared choice IDs. The host owns scoring, presentation and winner selection.

## 8. Tenant controls and observability

Public IDs ship in static bundles. Public creation is explicitly enabled per app with hard caps. Origin checks help browser deployments but do not authenticate a developer. Require separate authorization for reserved codes, privileged administration and billing changes. Optional sandbox uses short lifetimes and isolated quotas. A universal join page would need a global alias or app selector because codes can collide. Only redirect to verified application routes.

Use short-lived, single-use tickets and purpose-bound credentials from standard libraries. Rotate resume secrets on successful rebind with idempotent retry handling. Revoke prior sockets. Keep host credentials out of shared storage by default. Apply creation, lookup, connection, input and egress limits per tenant and session. Account for venue NAT when setting IP limits. Do not log raw codes, credentials, message contents or private snapshots.

Measure allocation and join latency, reconnect success, relay processing percentiles, queued bytes, event loop lag, snapshot failures, clock uncertainty and egress. Avoid participant IDs as metric labels. Meter connection seconds, peak concurrency, accepted messages and delivered bytes. Count each usage record once and reconcile totals before charging. When metering is unavailable, limit new rooms according to policy and preserve running events where safe. Final pricing, retention periods, license and commercial SLA remain open.
