---
title: Write a client
description: The rules a good ConnKit client follows, in order, and a participant in plain JavaScript that follows them.
---

This page shows how to write a participant without the SDK. First come the rules, in the order in which a client meets them. Then comes a [complete participant](#a-participant-in-plain-javascript) in one file, and [a small host](#a-host-to-try-it-with) to try it with.

Write your own client if the SDK does not run where you need it. In browsers and in Node.js, use the [SDK](/docs/reference/client/).

You should have read [Connection](/docs/protocol/connection/). The details of each frame are on [Frames](/docs/protocol/frames/).

## The rules

### 1. Make up a key before you join

Create 32 or more random characters with a cryptographic generator and send them as `key` when you join. If the answer is lost, send the same key again. Otherwise one person ends up with two seats. Use a new key for each new participant.

### 2. Repeat with resume once you have a session

The answer to the join has a `sessionId`. From then on, get further tickets from `/v1/sessions/{id}/resume`, with the key as the credential until you have something better. Go back to the code only if you were never welcomed and `resume` says `EXPIRED` or `INVALID_CREDENTIAL`.

### 3. Connect to the address you are given

Resolve `relayUrl` against the endpoint and change `http` to `ws`, or `https` to `wss`. If the endpoint is encrypted, refuse an address that is not. Send `hello` as soon as the socket is open, and give the whole attempt a few seconds.

### 4. Store the secret, then send a frame

Every `welcome` has a new `resume` secret. Store it where it survives what your client should survive, and send a `ping` right after that. The `ping` makes the older secret invalid, so the order matters.

### 5. Notice a dead connection

Send a `ping` every 2 seconds or so. If nothing at all arrives for 4 seconds, treat the connection as lost and close it. Your system may take minutes to notice by itself. Also answer WebSocket pings, which nearly every library does without being told.

### 6. Wait between attempts

After a lost connection, resume. Wait about 250 milliseconds before the first attempt, double that after each failure up to 8 seconds, and take a random part off. Without the random part, every device in the room would come back in the same moment after a restart of the relay.

Keep trying after a connection was lost for as long as the person wants to be in the room. When joining for the first time, cap the wait between attempts at 3 seconds and stop after about 30 seconds with the last reason. Report `FULL` at once.

### 7. Know what is final

| Where | Final |
| --- | --- |
| HTTP answer | `"retryable": false` |
| `error` before `welcome` | `"retryable": false`, except `INVALID_CREDENTIAL`, which is about the ticket. Get another one. |
| `error` after `welcome`, or a close reason | `CLOSED`, `EXPIRED`, `KICKED`, `REPLACED`, `STALE_HOST`, `LIMIT_REACHED` and `VERSION_UNSUPPORTED`. Nothing else ends the membership. |

After a final code, forget the secret and stop. Above all, do not come back after `REPLACED`: the same member is connected elsewhere, and the two would push each other out forever.

### 8. Do not queue messages

If there is no connection, a message fails. Do not keep it and send it later, when it may be wrong: a button that was pressed a minute ago should not act now. After a reconnect, take the state from `welcome` and continue from there. Give important actions an ID of your own and let the host confirm them.

### 9. Ignore what you do not know

Skip unknown operations and fields. Do not fail on them, since a newer relay may send more than these pages describe.

### 10. Say goodbye

Send `leave` and wait for its `ack` before you close. If the connection is lost first, resume and send it again, for up to a minute.

### For a host

A host also has to do this:

- Send `ready` after every `welcome` whose `status` is `restoring`. Load the checkpoint first if the program has lost its state.
- Take `roster` of each `welcome` as the truth about who is there, and drop everybody else.
- Send a participant what it needs each time `presence` says `online`, also if it was online before.
- Check the `data` of every input. Participants can send anything.

## A participant in plain JavaScript

This file has no dependencies. It works in Node.js 24 and in current browsers.

```js title="client.js"
const TERMINAL = new Set(["CLOSED", "EXPIRED", "KICKED", "REPLACED", "STALE_HOST", "LIMIT_REACHED", "VERSION_UNSUPPORTED"]);
const LEAVE_MS = 60_000;
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const secret = () => Array.from(crypto.getRandomValues(new Uint8Array(32)), (byte) => byte.toString(16).padStart(2, "0")).join("");

/** What the relay said no to. `final`: asking again cannot help. */
class Refused extends Error {
  constructor(code, final) {
    super(code);
    this.code = code;
    this.final = final;
  }
}

export async function join({ endpoint, appId, code, onMessage, onState = () => {}, onStatus = () => {}, onEnd = () => {} }) {
  const key = secret();
  let session, credential; // What resumes the seat. The key does until the first welcome.
  let socket; // Only while welcomed.
  let samples = [];
  let clockEpoch;
  let welcomed = false; // Ever.
  let leaving = false; // Giving up the seat.
  let goodbye = () => {}; // Sends that on the current connection.
  let leaveBy = Infinity;

  async function post(path, body) {
    let response, answer;
    try {
      response = await fetch(new URL(path, endpoint), {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(5_000),
      });
      answer = await response.json();
    } catch {
      throw new Refused("UNREACHABLE", false); // No answer, or not from a relay.
    }
    if (response.ok && answer.ticket) return answer;
    throw new Refused(answer.code ?? "UNREACHABLE", answer.retryable === false);
  }

  async function getTicket() {
    if (credential) {
      try {
        return await post(`/v1/sessions/${session}/resume`, { credential });
      } catch (error) {
        const never = !welcomed && ["EXPIRED", "INVALID_CREDENTIAL"].includes(error.code);
        if (!error.final || !never) throw error;
        credential = undefined; // The ticket ran out before we got in, so join once more.
      }
    }
    const answer = await post(`/v1/apps/${appId}/joins`, { code, key });
    session = answer.sessionId;
    credential = key;
    return answer;
  }

  /** One connection. Resolves with why it ended, or undefined if only the connection is gone. */
  function connect({ relayUrl, ticket }, ready) {
    const url = new URL(relayUrl, endpoint);
    url.protocol = url.protocol.replace("http", "ws");
    if (new URL(endpoint).protocol === "https:" && url.protocol !== "wss:") throw new Refused("INVALID_DATA", true);
    return new Promise((resolve, reject) => {
      const ws = new WebSocket(url);
      let pinging, silence, leavingTimer;
      const end = (settle, value) => {
        clearTimeout(pinging);
        clearTimeout(silence);
        clearTimeout(leavingTimer);
        goodbye = () => {};
        ws.onopen = ws.onmessage = ws.onclose = null;
        ws.onerror = () => {};
        ws.close();
        socket = undefined;
        settle(value);
      };
      // Before the welcome this was a failed attempt, and after it a lost connection.
      const lose = () => (socket ? end(resolve) : end(reject, new Refused("UNREACHABLE", false)));
      const expectFrame = (ms) => {
        clearTimeout(silence);
        silence = setTimeout(lose, ms);
      };
      const ping = (quick = 0) => {
        ws.send(JSON.stringify({ v: 1, op: "ping", t1: performance.now() }));
        pinging = setTimeout(ping, quick > 0 ? 60 : 2_000, quick - 1);
      };

      expectFrame(5_000);
      ws.onerror = () => {}; // A close event follows.
      ws.onopen = () => ws.send(JSON.stringify({ v: 1, op: "hello", ticket }));
      ws.onclose = ({ reason }) => { // Says why if the last error frame got lost.
        if (!TERMINAL.has(reason)) return lose();
        if (socket) end(resolve, reason);
        else end(reject, new Refused(reason, true));
      };
      ws.onmessage = ({ data }) => {
        const frame = JSON.parse(data);
        expectFrame(4_000);
        switch (frame.op) {
          case "welcome":
            credential = frame.resume; // Keep it before the next frame, which makes the old one useless.
            welcomed = true;
            socket = ws;
            if (frame.clockEpoch !== clockEpoch) samples = [];
            clockEpoch = frame.clockEpoch;
            ping(7);
            goodbye = () => {
              ws.send(JSON.stringify({ v: 1, op: "leave", requestId: "bye" }));
              leavingTimer = setTimeout(lose, 5_000); // No answer, so try on a new connection.
            };
            if (leaving) return goodbye();
            ready();
            onStatus(frame.status);
            if (frame.state) onState(frame.state.data);
            return;
          case "pong": {
            const t4 = performance.now();
            samples.push({ rtt: t4 - frame.t1 - (frame.t3 - frame.t2), offset: (frame.t2 - frame.t1 + frame.t3 - t4) / 2 });
            samples = samples.slice(-16);
            return;
          }
          case "message":
            return onMessage(frame.event, frame.data);
          case "state":
            return onState(frame.data);
          case "hostStatus":
            return onStatus(frame.status);
          case "ack":
            if (leaving) end(resolve, "LEFT");
            return;
          case "error":
            if (!socket) { // The answer to hello. INVALID_CREDENTIAL is about the ticket, so get another one.
              const final = !frame.retryable && frame.code !== "INVALID_CREDENTIAL";
              return end(reject, new Refused(frame.code, final));
            }
            if (TERMINAL.has(frame.code)) return end(resolve, frame.code);
            console.warn("The relay refused a message:", frame.code);
        }
      };
    });
  }

  async function run(ready) {
    const giveUp = performance.now() + 30_000;
    for (let failures = 0; ; failures++) {
      if (performance.now() > leaveBy) return "UNCONFIRMED"; // The relay ends the seat by itself after a while.
      try {
        const reason = await connect(await getTicket(), () => {
          failures = 0;
          ready();
        });
        if (reason) return reason;
        if (welcomed && !leaving) onStatus("reconnecting");
      } catch (error) {
        if (!welcomed && (error.final || error.code === "FULL" || performance.now() > giveUp)) throw error;
        if (error.final) return leaving ? "LEFT" : error.code;
      }
      const most = Math.min(250 * 2 ** failures, welcomed ? 8_000 : 3_000);
      await wait(most / 2 + Math.random() * (most / 2));
    }
  }

  const ended = { promise: undefined };
  await new Promise((resolve, reject) => {
    ended.promise = run(resolve);
    ended.promise.then(onEnd, reject);
  });

  return {
    /** False if it was not sent. Nothing is kept for later. */
    send(event, data) {
      if (socket?.readyState !== WebSocket.OPEN) return false;
      socket.send(JSON.stringify({ v: 1, op: "send", event, data }));
      return true;
    },
    /** The relay's time, which every device in the room shares. */
    now() {
      const fastest = samples.toSorted((a, b) => a.rtt - b.rtt).slice(0, 3);
      const middle = fastest.toSorted((a, b) => a.offset - b.offset)[1];
      return middle && performance.now() + middle.offset;
    },
    /** Gives up the seat. True once it is gone, and false if the relay has not confirmed that within a minute. */
    async leave() {
      if (!leaving) {
        leaving = true;
        leaveBy = performance.now() + LEAVE_MS;
        goodbye();
      }
      let timer;
      const late = new Promise((resolve) => { timer = setTimeout(resolve, LEAVE_MS, "UNCONFIRMED"); });
      const reason = await Promise.race([ended.promise, late]);
      clearTimeout(timer);
      return reason !== "UNCONFIRMED";
    },
  };
}
```

What it leaves out:

- **Storing the secret.** It survives a lost connection, but not the end of the program. Keep `session` and `credential` somewhere to come back after that.
- **Collections.** Answering them needs `collection.submit` and a place for its receipts.
- **Sleep.** When a device wakes up, its timers can be late and its clock may have stood still. The SDK discards its clock samples then and sends a `ping` at once.
- **Checks.** It trusts the relay to send valid frames.

## A host to try it with

This one returns every message to its sender. It does not reconnect, so it is only good for a test.

```js title="host.js"
const endpoint = "http://localhost:4000";
const response = await fetch(`${endpoint}/v1/apps/demo/rooms`, {
  method: "POST", headers: { "content-type": "application/json" }, body: "{}",
});
const { code, relayUrl, ticket } = await response.json();
const ws = new WebSocket(new URL(relayUrl, endpoint.replace("http", "ws")));
const send = (frame) => ws.send(JSON.stringify({ v: 1, ...frame }));
ws.onopen = () => send({ op: "hello", ticket });
ws.onmessage = ({ data }) => {
  const frame = JSON.parse(data);
  if (frame.op === "welcome") console.log(`Room ${code}`);
  if (frame.op === "presence") console.log(frame.member, frame.state);
  if (frame.op === "message") {
    console.log(frame.from, frame.event, frame.data);
    send({ op: "send", to: { member: frame.from }, event: "echo", data: frame.data });
  }
};
```

## Run it

Save both files in a new folder, and this one next to them:

```js title="main.js"
import { join } from "./client.js";

const room = await join({
  endpoint: "http://localhost:4000",
  appId: "demo",
  code: process.argv[2],
  onMessage: (event, data) => console.log(event, data),
  onStatus: (status) => console.log("Status:", status),
  onEnd: (reason) => console.log("The end:", reason),
});
room.send("hello", { from: "plain JavaScript" });
setTimeout(() => room.leave(), 3_000);
```

Files that end in `.js` need `"type": "module"` in a `package.json`, or let Node.js find out by itself, which version 24 does.

1. In the repository, run `pnpm install` and `pnpm build`, then start a relay. It serves the folder you name, but here you only need the relay:

   ```sh
   node apps/local/dist/cli.js serve .
   ```

2. In your folder, start the host. It prints a room code.

   ```sh
   node host.js
   ```

3. In another terminal, join with that code:

   ```sh
   node main.js FFRAJP
   ```

The participant prints this:

```
Status: active
echo { from: 'plain JavaScript' }
The end: LEFT
```

And the host:

```
Room FFRAJP
p1 online
p1 hello { from: 'plain JavaScript' }
p1 departed
```

To see it come back, raise the 3 seconds in `main.js`, and start the relay with `--data rooms.db` so that rooms outlive it. Stop the relay and start it again. The participant prints `Status: reconnecting`, then `Status: suspended`, because this host does not come back.

## Next steps

- Compare your client with the [fixtures](/docs/protocol/overview/#fixtures).
- Read [Protocol limits](/docs/protocol/limits/) before you send often or much.
- [Connection](/docs/protocol/connection/#clock-samples) explains the clock in `now()`.
