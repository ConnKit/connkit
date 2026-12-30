# ConnKit audience collections

Extension to the [room protocol](specification.md) · [Delivery milestones](implementation-plan.md)

Polls and payload collections work since M3, in memory and SQLite. Collection-only mode, summary presence and everything under [Scale experiment](#scale-experiment) are M7.

A **collection** is a room-scoped request for responses. A **poll** is a convenience wrapper for a choice collection. This keeps the common case short while supporting text, predictions, questions and structured inputs. Use ordinary messages for immediate two-way interaction and timed buzzer arbitration.

## Host and participant experience

The host still has broadcast, group and private delivery. In collection-only mode the relay rejects ordinary participant sends, even from modified clients. Use summary presence instead of per-member callbacks. Allow direct host replies by participant ID without downloading a full roster.

```ts
// Host using @connkit/sdk
const poll = await room.createPoll({
  target: { group: "audience" },
  prompt: { title: "Which round next?" },
  choices: ["music", "history", "science"],
  durationMs: 60_000,
});

// Run on demand, for example when the operator clicks Preview.
const preview = await poll.results();
room.group("displays").send("preview", preview.counts);

// Close is a barrier. The returned totals are final.
const final = await poll.close();
room.broadcast("roundSelected", selectRound(final.counts));
```

```ts
// Eligible phone. The application renders its own controls.
player.onCollection(collection => {
  if (collection.kind !== "choice") return;
  renderChoices(collection.prompt, collection.choices, async choice => {
    const receipt = await collection.submit(choice);
    showAccepted(receipt.choice);
  });
});
```

For a suggestion box the host requests a bounded page only when ready. A cursor is opaque and exclusive. Processing the same page twice must be safe.

```ts
const box = await room.createCollection({
  target: "all", prompt: { title: "Ask a question" },
  durationMs: 120_000, maxBytes: 1024, maxPerMember: 3,
});
const page = await box.read({ after: savedCursor, limit: 50 });
for (const item of page.items) {
  await saveOnce(item.id, item.memberId, item.data);
}
await saveCursor(page.next);
```

Persist the collection ID with the cursor. A replacement host calls room.collections.list() and room.collections.get(id) to recover handles. Raw reads never delete data. A host can privately acknowledge a suggestion with room.sendTo(memberId, event, data). Displaying untrusted text safely remains the application's responsibility.

## Semantics

| Concern | Initial rule |
| --- | --- |
| Target | All, one member or one host-managed group. Check current eligibility on announcement, resume and submission. Newly eligible members receive open requests. Revocation blocks new submissions. Previously accepted responses remain. |
| Lifecycle | Create and open atomically, push definition to eligible sockets, close explicitly or at a server deadline. No reopen. A new round gets a fresh ID. |
| Choice | One immutable choice per participant ID. Validate allowed IDs. Return counts including zeroes and total accepted. No raw voter export by default. A device identity is not proof of a unique human. |
| Payload | Bounded opaque JSON with append-only receipts. Default one per member. Host reads in commit order. No arbitrary aggregation code. |
| Visibility | Only host reads results. Respondent receives its own receipt and submission status on resume. The host decides whether to share totals or selected answers. |
| Suspension | Already-open collections continue accepting eligible submissions until deadline while the host is away. This is an explicit exception to paused gameplay. No new joins during suspension. Session expiry terminates all collections. |
| Retention | Keep closed results until session expiry or a declared retention deadline, initially 30 minutes after close, whichever comes first. Return expiresAt and a distinct EXPIRED error. Never silently truncate accepted entries. |

## Protocol and concurrency

Use authenticated control operations collection.create, list, get, submit, results, read and close. Server notifications opened, revoked and closed carry session, collection ID and revision. Do not push individual submissions or automatic tally updates to the host. SDK reconciles the eligible open list after reconnect. Retry creation and closure with stable request IDs. Only the current host generation can manage or read collections.

1. Assign a submission ID once per user action. Bind it to session, collection and authenticated member. On a retry, return the original receipt even after close during retention. Reject conflicting reuse. Never trust client-supplied identity.
2. At the authoritative store serialize admission, membership version check, deadline, limits, deduplication, append or increment, revision and receipt. Acknowledge only after commit. Reject a second distinct vote with ALREADY_SUBMITTED. When admission fails, do not advance counters.
3. Serialize close with submissions. Include every commit preceding close and reject later writes. Check the deadline on each new admission even if the expiry worker is delayed. Closing a payload collection returns a final high-water cursor and count. Drain through that cursor after close.
4. A choice read returns one consistent revision. A payload page includes next, highWater and hasMore. Capture highWater on the first page and accept it as an upper bound on subsequent reads so a busy collection can be drained in finite time. Start another read after the previous highWater for later arrivals. Reject cursors from other collections. An empty read retains the prior cursor.
5. Use host-selected refresh, with at most one in-flight read per collection in the SDK. Support ifRevision for unchanged totals. A slow host does not block admissions until declared storage quotas are reached.

Proposed limits for load tests are eight simultaneous collections per room, 64 choices, 2 KiB per payload, 100 records or 64 KiB per page, and 16 MiB stored response data per room. Apply the smaller byte limit first, including envelope overhead on the wire. Collection pages use a separate frame limit from ordinary 16 KiB events. Reserve receipt capacity and enforce byte, per-member and tenant limits before accepting a response. Return FULL or RATE_LIMITED explicitly. Meter submissions, stored bytes and result egress.

### Rules fixed in M3

- `collection.get` returns the results too, so there is no `results` operation. `collection.read` is refused for a poll, since it would show who voted for what. With `ifRevision` an unchanged collection comes back as null.
- Creation is repeated safely with a `key` that the client chooses. A submission ID is unique per member. The ID a host reads is `member/submission`.
- Participants learn when a collection opens, closes or is no longer meant for them. They never see the target, revision or totals.
- The deadline runs in wall-clock time, so it holds across a restart of the relay.
- Reading does not notify anyone. The host is told when a collection closes by its deadline, not of each answer.
- Limits: 8 open and 1,000 in the life of a room, 64 choices, 2 KiB per answer, 100 answers per member, 100 answers or 64 KiB per page, and 16 MiB of answers per room with 128 bytes counted on top of each. Beyond that FULL. A collection lasts up to 24 h. Closed ones are deleted 30 min after they closed, even if the relay was off at the time, and then give EXPIRED.
- Each admission is one commit. Batching is left to M7, when acknowledgment latency under load is measured.

## Storage decision

Start with one room owner and a collection store interface. Use memory for development, SQLite transactions for persistent LAN and PostgreSQL for the first durable hosted implementation. Store definitions, unique receipts, choice counts and ordered payload rows separately from host checkpoints. Index payloads by session, collection and commit sequence. A single serialized writer can batch admissions into bounded transactions. Assign sequence in commit order to prevent cursor gaps. Compare batch sizes against acknowledgment latency.

Redis is a reasonable option for short-lived high-volume collections if benchmarks justify it. Keep collection keys in one cluster slot, use an atomic server-side operation for receipts and counters or ordered entries, and expire all related keys together. Do not rely on Pub/Sub for retained results. Do not promote the disposable discovery cache to the authoritative response store. A Redis-backed profile needs explicit eviction, durability, fencing and failover tests. Until it meets the promised recovery contract, keep durable receipts in the transactional store and use Redis only for rebuildable views. Final reads must bypass stale views.

## Scale experiment

At 5,000 phones choosing between four options, a single final read should return four counters and metadata. It should produce zero individual vote callbacks on the host. The relay still processes 5,000 submissions and receipts. With 5,000 free-text responses and 50 per page the host needs at least 100 reads to consume everything. Paging controls when work happens. Only aggregation reduces the information transferred.

Test mixed groups, late joins, revoked membership, duplicate submissions across sockets, dropped acknowledgments, close races, full storage, stale cursors, host adoption mid-page and owner failure during commits. Verify totals against unique accepted receipts. Record p95/p99 admission, result latency, event loop lag, bytes to host and peak store memory. Repeat with the host making no reads until close.
