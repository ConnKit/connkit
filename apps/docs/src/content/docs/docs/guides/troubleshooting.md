---
title: Troubleshooting
description: Find the cause of connection problems, missing messages and errors by what you see.
---

Look for what you see in the headings, or go by the [error code](#by-error-code). First make errors visible. Many problems are already explained there:

```ts title="debug.ts"
import type { HostRoom, Participant } from "@connkit/sdk";

/** Call it right after you get the room. */
export function logProblems(room: HostRoom<any> | Participant<any>): void {
  room.onError((error) => console.warn("refused", error.code, error.event, error.message));
  room.onClose((error) => console.warn("closed", error.code, error.message));
  room.onConnection((state) => console.info(state, room.stats));
}
```

If phones cannot load your web page at all, the problem is the network. See [Local network](/docs/self-hosting/local-network/).

## "The relay cannot be reached"

Code `UNREACHABLE`. The request failed, timed out, or something other than a relay answered.

| Cause | Fix |
| --- | --- |
| The relay is not running | Start it, and open the address that it prints |
| In a browser, the page comes from another origin than the relay, for instance a development server | See [below](#the-page-and-the-relay-have-different-origins) |
| `endpoint` has a wrong address, or `localhost` on a phone | Leave `endpoint` out if the relay also serves the page. Outside a browser it is required. On a phone, `localhost` is the phone. |
| An `https` page with an `http` relay | See [below](#the-page-uses-https-and-the-relay-does-not) |
| The network has a sign-in page | Sign in on the device first |

The browser's network panel shows which: look for the request that starts with `/v1/`.

## The page and the relay have different origins

The console shows a CORS error, and the app gets `UNREACHABLE`. The local relay accepts browser requests only from pages that it served itself. This cannot be turned off. Programs outside a browser, such as a Node.js script, are not affected.

- Build your pages and serve them with `connkit serve <folder>`. Leave `endpoint` out.
- During development, let your development server pass `/v1` on to the relay, including WebSockets, and leave `endpoint` out. With Vite:

  ```ts
  // vite.config.ts
  export default {
    server: { proxy: { "/v1": { target: "http://localhost:4000", ws: true } } },
  };
  ```

  The origin is the scheme, host and port together, so `localhost:5173` and `localhost:4000` are different.

## The page uses HTTPS and the relay does not

The console mentions mixed content, and the app gets `UNREACHABLE`. Browsers do not let an `https` page connect to an unencrypted relay on the network. A page on a public web host therefore cannot use a relay that runs with plain HTTP on your laptop.

Serve the page from the relay itself, or [give the relay a certificate](/docs/self-hosting/https/). A page on another host still has another origin, so a certificate alone does not help there.

## "Nothing was found with that code or ID"

Code `NOT_FOUND` from `join` or `adopt`.

| Cause | Fix |
| --- | --- |
| The code is mistyped | Generated codes never contain `0`, `1`, `I`, `L`, `O`, `U` or `V`. Case does not matter. Use the link or a QR code. |
| The room has ended, for example because the host called `close` or no host was there for 15 minutes. If `join` had found the room before, it says `CLOSED`. | Open a new one |
| The relay was restarted without `--data` | All rooms are gone. Open a new one, and use [`--data`](/docs/self-hosting/restarts/) next time. |
| The two apps use different `appId` values | Create the client in one file that both import |
| The two apps use different relays | Compare the addresses |

## It says "Reconnecting" and never recovers

`onConnection` reported `reconnecting`, and nothing follows. The SDK keeps trying with pauses of up to 8 seconds and gives up only when the relay says that the place is gone. So the relay cannot be reached.

- Check that the relay runs and its computer is awake and has the same address as before. If the address changed, apps that are already open cannot find it.
- If a web page loads but the connection never holds, a proxy, a content filter or an antivirus program may block WebSockets. Turn it off or [use HTTPS](/docs/self-hosting/https/), which hides the traffic from most of them.
- Look at `room.stats.reconnects`. If it goes up all the time, connections succeed and break again. That suggests a weak network, or a device that is too slow for what it is sent: the relay disconnects a device that is 2 seconds or 512 KiB behind.

## The host is away

Participants see `hostOnline` as `false`, `send` returns `PAUSED`, and joining fails with `HOST_AWAY` if the host is still away when the SDK finishes trying, within 30 seconds.

| Cause | Fix |
| --- | --- |
| The host app is closed, asleep or offline | Open it again, in a browser in the same tab. It must start with `resumeHost`. |
| The host was reloaded or restarted and opened a new room | Call `app.resumeHost()` first, and `app.host()` only if that returns `undefined` |
| The host came back and never called `ready` | See the next section |
| The host device is lost | [Take over](/docs/guides/take-over-a-room/) from another one |

## The room stays in "restoring"

`room.status` is `restoring` on the host after `resumeHost` or `adopt`, and participants keep waiting. The SDK does not know whether your app has restored its data. It waits for `room.ready()`.

If `ready()` rejects with `NOT_RESTORED`, no checkpoint was read:

- If your app saves checkpoints, call `await room.getCheckpoint()` first. It returns `undefined` if none was ever saved.
- If there is nothing to restore, call `room.ready({ restart: true })`.

```ts
if (room.status === "restoring") {
  const saved = await room.getCheckpoint();
  if (saved) restore(saved.data);
  await room.ready({ restart: saved === undefined });
}
```

The status is also `restoring` after `transfer`, until another device takes over or you call `ready()` to take it back.

## "The saved state does not fit this version of the page"

Code `INCOMPATIBLE` from `getCheckpoint`. The checkpoint was saved with another `schema`, or your `read` function threw. In the second case `error.cause` has the reason.

Open the version of the app that saved it, add a `read` function that [converts old data](/docs/guides/take-over-a-room/#change-the-format-of-the-checkpoint), or start over with `ready({ restart: true })`.

## "This room was opened again somewhere else"

Code `REPLACED` in `onClose`. The same place in the room is now used by another copy of the app, and the newer one wins. In a browser, usually someone duplicated the tab, which copies the session storage and with it the place. Outside a browser, two programs share one `store`.

- To test with several participants, open the join link in new tabs instead of duplicating one.
- If it happens to a user, tell them to go on in the other tab, and offer to join again here, as someone new.

`STALE_HOST` is different: another *device* took over as the host. Do not open a new room automatically.

## "Too many requests at once"

Code `RATE_LIMITED` in `onError`. The message was dropped. A participant may send 20 messages per second, with bursts of 40, and a host 200 with bursts of 400.

Almost always something is sent from an `input`, `pointermove` or `scroll` handler, which can run more than 60 times per second. Send at most every 100 ms, and always send the last value:

```ts title="throttle.ts"
/** Calls `send` at most every `ms`, and always with the last value. */
export function throttled<T>(send: (value: T) => void, ms = 100): (value: T) => void {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let next: { value: T } | undefined;
  const run = () => {
    timer = undefined;
    if (!next) return;
    const { value } = next;
    next = undefined;
    timer = setTimeout(run, ms);
    send(value);
  };
  return (value) => {
    next = { value };
    if (timer === undefined) run();
  };
}
```

If you get it with few messages, they are large. A participant may send 64 KiB per second, with bursts of 512 KiB, and a host 1 MiB, with bursts of 4 MiB. Also, a room may deliver 8 MiB per second in total, counted for each recipient. On a relay of your own you can [change these limits](/docs/self-hosting/limits/#change-a-limit).

If an app goes on far beyond that, the relay reads its messages more slowly. `send` then returns `BACKPRESSURE`, and what was sent arrives late.

## Messages do not arrive

Go through these in order:

1. **Was it sent?** Log what `send` returns. Anything but `SENT` was dropped. `SENT` itself means only that it left this device.
2. **Was it refused?** `onError` shows `RATE_LIMITED`, or `INVALID_DATA` if your own validator threw. For the latter, `error.event` has the event name.
3. **Was anyone listening?** Add listeners before the first `await` that follows getting the room. Messages that arrive earlier are not kept.

   ```ts
   const room = await app.host();
   room.on("press", handle); // Right
   await loadPictures();
   room.on("press", handle); // Too late
   ```

4. **Was the recipient connected?** Nothing is stored for later. Send the current state again on `onPresence` with `online`. See [Handle disconnects](/docs/guides/handle-disconnects/).
5. **Is the recipient in the group?** Sending to an empty or misspelled group is not an error.
6. **Is the event name the same on both sides?** An event that nobody listens to is ignored silently. Use one shared type for both apps.

## The state is missing after joining

`onState` is not called for the state that a participant gets on joining. That one is already in `participant.state`. Read it first, then listen:

```ts
render(participant.state);
participant.onState(render);
```

If `participant.state` is `undefined`, the host has not called `setState` yet, its call was rejected, or your `validate.state` function refused the data.

## The room is full, or the relay is busy

| Code | Meaning | Fix |
| --- | --- | --- |
| `FULL` from `join` | All places in this room are taken. Someone who lost the connection keeps theirs for 90 seconds. | Open the room with a larger `maxPlayers`. The default is 100, the local relay allows 250. |
| `FULL` from `host` | The relay has no space for another room. The local relay holds 64. | End rooms that are not needed |
| `FULL` from `createPoll` or `createCollection` | 8 questions are open, or the room has had 1,000 | Close one, or open a new room after 1,000 |
| `BUSY` | The relay has no connection to spare at the moment. It can change within seconds. | Try again shortly. `join` already does so for 30 seconds. |

All of them are `retryable`, but a full room may stay full, so `join` reports that at once instead of waiting.

## Participants drop out and come back as someone new

A participant whose ID changes has joined again instead of resuming.

- Start with `app.resume(code)`, and call `app.join(code)` only if that returns `undefined`.
- In a browser, `resume` works in the same tab. Session storage is not shared with other tabs, and some browsers block it in private mode.
- In Node.js there is no session storage. Pass a [`store`](/docs/guides/handle-disconnects/#without-a-browser) to resume after a restart.
- After 90 seconds without a connection the place is given up. A phone that was locked for longer comes back to `INVALID_CREDENTIAL`. Let the person join again.

## By error code

Errors have a `code`, a `message` for people and `retryable`. The most common ones:

| Code | First thing to check |
| --- | --- |
| `UNREACHABLE` | [Is the relay running, and is the origin the same?](#the-relay-cannot-be-reached) |
| `DISCONNECTED` | The call was made while reconnecting. Repeat it once `onConnection` reports `online`. |
| `NOT_FOUND` | [The code, and that the room still exists](#nothing-was-found-with-that-code-or-id) |
| `HOST_AWAY` | [The host app](#the-host-is-away) |
| `HOST_ACTIVE` | The old host still counts as connected. Wait up to 30 seconds and adopt again. |
| `STALE_HOST` | Another device hosts the room now |
| `NOT_RESTORED` | [Call `getCheckpoint` before `ready`](#the-room-stays-in-restoring) |
| `INCOMPATIBLE` | [The `schema` of the checkpoint](#the-saved-state-does-not-fit-this-version-of-the-page) |
| `INVALID_CREDENTIAL` | In `onClose`: the place was given up, so join again. From `adopt`: the recovery code is wrong or was replaced by a newer one. |
| `REPLACED` | [A duplicated tab](#this-room-was-opened-again-somewhere-else) |
| `RATE_LIMITED` | [Handlers that send too often](#too-many-requests-at-once) |
| `FULL`, `BUSY` | [Which of the two](#the-room-is-full-or-the-relay-is-busy) |
| `TOO_LARGE` | 16 KiB per message, 32 KiB for the public state, 256 KiB for a checkpoint. Send an address instead of a picture. |
| `INVALID_DATA` | A validator threw, or the data is not JSON |
| `CLOSED` | The host ended the room, or the relay was stopped without `--data` |
| `EXPIRED` | No host was there for 15 minutes, a relay lost its rooms, or the results of a poll were deleted |
| `CODE_TAKEN` | Another room uses the code you asked for |
| `VERSION_UNSUPPORTED` | The app is older or newer than the relay. Reload or update it, and use the same ConnKit version for both. |

[Errors](/docs/reference/errors/) has all codes.

## Report a bug

Open an [issue on GitHub](https://github.com/ConnKit/connkit/issues) with:

- What you did, what you expected and what happened
- The commit of ConnKit that you use (`git rev-parse HEAD`)
- Browser or Node.js, and operating system, of each device involved, with versions
- `error.code`, `error.retryable`, and `error.cause` if there is one
- `room.stats` and `room.clock.status` of the affected device
- How the devices are connected, and the command that started the relay
- The output of `connkit serve … --stats` around that time. It contains only totals.

The best report has a small app that shows the problem, or says that one of the [examples](/docs/examples/) shows it too.

Leave out recovery codes, access keys, session storage and `.har` files. They contain [secrets](/docs/guides/security/#keep-these-secret).

## Next steps

- [Local network](/docs/self-hosting/local-network/) covers Wi-Fi, firewalls and guest networks.
- [Handle disconnects](/docs/guides/handle-disconnects/) helps to avoid most of the above.
