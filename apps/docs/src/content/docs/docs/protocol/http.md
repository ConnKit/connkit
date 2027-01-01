---
title: HTTP
description: The four endpoints that give a client a ticket, with requests, answers and refusals.
---

A client uses HTTP to get a ticket for the [WebSocket connection](/docs/protocol/connection/). There are four endpoints, and all of them are `POST` with a JSON body.

| Endpoint | For |
| --- | --- |
| [`/v1/apps/{app}/rooms`](#create-a-room) | A host that opens a room |
| [`/v1/apps/{app}/joins`](#join-a-room) | A new participant |
| [`/v1/sessions/{id}/resume`](#resume) | A host or participant that was in the room before |
| [`/v1/apps/{app}/adoptions`](#take-over-a-room) | A device that wants to become the host of a running room |

The two WebSocket paths are [`/v1/relay` and `/v1/relay/host`](#socket-paths).

## Requests and answers

Send `content-type: application/json` and a body of at most 4,096 bytes. `{app}` is the app ID, `{id}` the `sessionId` of an earlier answer. Unknown fields in the body are ignored.

To try the examples below, start a relay in the repository after `pnpm install` and `pnpm build`. It serves the folder you name, which can be any.

```sh
node apps/local/dist/cli.js serve .
```

A success has status 200 and these fields:

| Field | Meaning |
| --- | --- |
| `sessionId` | The room, for `resume`. Unlike the code, it never refers to another room later. |
| `relayUrl` | Where to open the WebSocket. Absolute, or relative to the address of the request. Replace `http` with `ws` and `https` with `wss`. A client that came over HTTPS must refuse to go on without encryption. |
| `ticket` | For [`hello`](/docs/protocol/connection/#hello-and-welcome). Works once, within 30 seconds. |
| `code` | Only when creating and taking over. The room code. |
| `joinOrigin` | Only when creating and taking over, and only if participants reach the relay at another origin than the host. `connkit serve --lan` sends its network address here. |
| `keyed` | Only when joining with a `key`. `true` means that the relay will know the `key` again. |

### Refusals

Any other status comes with a body like this:

```json
{ "code": "HOST_AWAY", "retryable": true }
```

Go by the body. The status is for proxies and logs.

| Body | What to do |
| --- | --- |
| `retryable` is `true` | The same request can succeed later. Try again [with growing delays](/docs/protocol/write-a-client/#6-wait-between-attempts), or offer it to the person. |
| `retryable` is `false` | The same request cannot succeed. Stop. |
| A known code without `retryable` | Use the value from the [list of codes](/docs/reference/errors/) |
| Anything else, such as a login page of the venue's Wi-Fi | You did not reach a relay. Try again later. |

The flag wins over what you know about a code: a relay may send `EXPIRED` with `"retryable": true`.

These can happen on every endpoint:

| Status | Code | Retry | When |
| --- | --- | --- | --- |
| 400 | `MALFORMED` | No | Not JSON, another content type, or a missing or wrong field |
| 404 | `NOT_FOUND` | No | No such path, or not a valid app ID |
| 405 | No body | No | Another method than `POST` |
| 413 | `TOO_LARGE` | No | The body is over 4,096 bytes |
| 500 | `INTERNAL` | Yes | Something failed on the relay, or it is stopping |

The [managed service](/docs/managed-service/) can also answer with `FORBIDDEN` (403), `RATE_LIMITED`, `TOO_MANY_ROOMS` and `LIMIT_REACHED` (429). The first and the last are final.

### Other origins

`connkit serve` sends no CORS headers, so a page in a browser can only use the relay that served it. Clients outside a browser are not affected. The managed service accepts pages from the origins that are set for the application.

## Create a room

`POST /v1/apps/{app}/rooms`

| Field | Type | Meaning |
| --- | --- | --- |
| `maxPlayers` | Integer, optional | Seats for participants. 1 to 250, and 100 if left out. |
| `code` | String, optional | The room code you want, 4 to 16 letters and digits. Without it the relay picks six characters. |
| `key` | String, optional | A new secret of 32 to 128 characters that the client makes up |

```sh
curl http://localhost:4000/v1/apps/demo/rooms \
  -H 'content-type: application/json' \
  -d '{"code":"GALA","maxPlayers":8,"key":"0123456789abcdef0123456789abcdef"}'
```

```json
{"sessionId":"hggOYBDyrhx5xXol","ticket":"0cqwgXT6kGNjHQEgQb-k10fyeIIklyA3GTkcuIM099o","relayUrl":"/v1/relay/host","code":"GALA"}
```

The room is not open yet. Until the host has said `hello`, joining gives `HOST_AWAY`, and if it does not do so before the ticket runs out, the room is gone.

Always send a `key`, made from a cryptographic random source. If the answer gets lost, the same key gets a new ticket for the same room. Without a key you would open a second one. The key stops working with the host's first frame after its `welcome`. Do not use it again after that: the relay of `connkit serve` takes it for a new request and opens another room. To come back to a room, use [`resume`](#resume).

If you had to repeat the request and the first `hello` had arrived after all, the `welcome` has the status `restoring`. Send [`ready`](/docs/protocol/frames/#ready) then.

| Status | Code | Retry | When |
| --- | --- | --- | --- |
| 400 | `MALFORMED` | No | Also for a code that cannot be one, `maxPlayers` out of range, or a `key` that is too short |
| 409 | `CODE_TAKEN` | No | Another room of this app has the code |
| 503 | `FULL` | Yes | The relay has as many rooms as it allows |
| 503 | `BUSY` | Yes | The relay has no free connection right now. Passes within seconds. |

Some applications on the managed service need an access key to open rooms or to use a reserved code. It goes into a header: `Authorization: Bearer ck_…`. `connkit serve` ignores it.

## Join a room

`POST /v1/apps/{app}/joins`

| Field | Type | Meaning |
| --- | --- | --- |
| `code` | String | The room code |
| `key` | String, optional | A new secret of 32 to 128 characters that the client makes up |

This needs a room with a connected host. [`host.js`](/docs/protocol/write-a-client/#a-host-to-try-it-with) opens one and prints its code.

```sh
curl http://localhost:4000/v1/apps/demo/joins \
  -H 'content-type: application/json' \
  -d '{"code":"GALA","key":"5f0c1d7be2a94e6f8b3a7c20d19e4f65"}'
```

```json
{"sessionId":"0gmuM77a6rlpUHU3","ticket":"x6HFbyUUC0C0VEEFZuHjiTPFfldopJBiqn0mfdmvMoE","relayUrl":"/v1/relay","keyed":true}
```

The seat is reserved as long as the ticket is valid. The host hears of the participant after `hello`.

With a `key`, repeating the request is safe: it gets another ticket for the same seat. The key is also the seat's first credential for [`resume`](#resume). Both end with the client's first frame after its `welcome`, and from then on the same key would mean a new participant. Without a `key`, every request takes another seat.

Once you have a `sessionId`, repeat with `resume` and the key instead of the code, because a code can pass to another room. If that gives `EXPIRED` or `INVALID_CREDENTIAL`, you never got in, so join again. `CLOSED` means that the host has ended the room. Report that, or try the code once more if another room may have it by now.

If a join gives `NOT_FOUND` after an earlier attempt got a ticket or `HOST_AWAY`, the code was right and the room has ended. Tell the person that, so that they do not look for a typing error. Other refusals prove nothing about the code.

If the answer does not have `keyed: true`, the relay ignored the key. Then do not repeat a join after the socket was opened, or the host may see two participants.

| Status | Code | Retry | When |
| --- | --- | --- | --- |
| 401 | `INVALID_CREDENTIAL` | No | The `key` belongs to the host |
| 403 | `KICKED` | No | The host removed the seat of this `key` |
| 404 | `NOT_FOUND` | No | No room has this code, or it cannot be one |
| 409 | `HOST_AWAY` | Yes | The room has no host at the moment, or one that is not ready |
| 503 | `FULL` | Yes | Every seat is taken. One may become free, but nobody knows when, so tell the person at once instead of waiting. |
| 503 | `BUSY` | Yes | The relay has no free connection right now. Worth waiting for. |

## Resume

`POST /v1/sessions/{id}/resume`

| Field | Type | Meaning |
| --- | --- | --- |
| `credential` | String | The `resume` secret of the newest `welcome`. Before the first one, the `key` or `claim` of the request. |

```sh
curl http://localhost:4000/v1/sessions/0gmuM77a6rlpUHU3/resume \
  -H 'content-type: application/json' \
  -d '{"credential":"5f0c1d7be2a94e6f8b3a7c20d19e4f65"}'
```

```json
{"sessionId":"0gmuM77a6rlpUHU3","ticket":"YYDbUikzCcW21PuclFSx9ZuU1Mq3duSmfWaEVSjphBI","relayUrl":"/v1/relay"}
```

It works for hosts and participants, in every state of the room, and also while the old connection still looks alive to the relay. Nothing changes until the ticket is used. Each request replaces the unused ticket of the one before. [Connection](/docs/protocol/connection/#resume) explains when to use which secret.

| Status | Code | Retry | When |
| --- | --- | --- | --- |
| 401 | `INVALID_CREDENTIAL` | No | The secret is wrong or outdated, or the seat was given up |
| 403 | `KICKED` | No | The host removed the seat of this join `key` |
| 409 | `STALE_HOST` | No | This was the host, and another device has taken over |
| 410 | `CLOSED` | No | The host has ended the room. The relay remembers the last 256 such rooms until it stops. |
| 410 | `EXPIRED` | No | The room has ended in another way or longer ago, or never existed here |

For a room that is over, the answer does not depend on the credential, as the relay has forgotten who was in it.

## Take over a room

`POST /v1/apps/{app}/adoptions`

| Field | Type | Meaning |
| --- | --- | --- |
| `code` | String | The room code |
| `credential` | String | A recovery code or a transfer code that the current host got from the relay. Case, spaces and dashes do not matter. |
| `claim` | String | A new secret of 32 to 128 characters that the client makes up |

```sh
curl http://localhost:4000/v1/apps/demo/adoptions \
  -H 'content-type: application/json' \
  -d '{"code":"GALA","credential":"CJBE-ZJ27-D9BS-RC3F","claim":"c61e0b6f4d3f4a0c9a37b1f5d8e2a794"}'
```

```json
{"sessionId":"0gmuM77a6rlpUHU3","ticket":"4KTpDL9e1TOlP-o2SoAubWcQO__lJ8WTLuXWJ0IAYP0","relayUrl":"/v1/relay/host","code":"GALA"}
```

The ticket is an application, not a promise. Everything is checked again at `hello`, and of several devices the first to say `hello` wins. The others get `STALE_HOST`.

Keep the same `claim` when you repeat the request. If the first attempt won without your hearing of it, the claim finds the seat it won.

| Status | Code | Retry | When |
| --- | --- | --- | --- |
| 401 | `INVALID_CREDENTIAL` | No | The recovery code is wrong or was replaced, or the transfer code is wrong, used or ran out |
| 404 | `NOT_FOUND` | No | No room has this code |
| 409 | `HOST_ACTIVE` | Yes | A recovery code works only while the room waits for its host. The relay needs up to 30 seconds to notice that a device is gone, and a host that came back has 2 minutes to become ready. |
| 409 | `STALE_HOST` | No | This claim won once, and another device has taken over since |

## Socket paths

| Path | Largest frame | Accepts |
| --- | --- | --- |
| `/v1/relay` | 17 KiB | Everyone |
| `/v1/relay/host` | 260 KiB, enough for a checkpoint | Hosts only. Others get `FORBIDDEN` after `hello`. |

Do not build these addresses yourself. Use `relayUrl`.

If the relay has no connection left, the upgrade is answered with status 503. Resume or join again after a delay.
