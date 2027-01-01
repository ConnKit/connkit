---
title: Private messages and groups
description: Send to one participant or to a group, give devices roles such as display and controller, and keep secrets out of public state.
---

A host reaches participants in four ways. Choose by who may know the data.

| Call | Who gets it | Who misses it |
| --- | --- | --- |
| `player.send(event, data)` | One participant | They do, if they are not connected |
| `room.sendTo(memberId, event, data)` | The same, when you have only the ID | The same |
| `room.group(name).send(event, data)` | Everyone in the group when the relay gets the message | Members who are not connected |
| `room.broadcast(event, data)` | Every connected participant | Everyone else |
| `room.setState(data)` | Everyone, including those who join or come back later | Nobody who stays |

Participants can send only to the host. To let two of them talk, the host passes the message on.

## Reply to one participant

Every input listener gets the sender, so a private reply is one call:

```ts
room.on("draw", (player) => {
  player.send("hand", hands.get(player.id) ?? []);
});
```

`room.sendTo` is for IDs that you kept, such as `memberId` of an answer to a [collection](/docs/guides/polls-and-answers/). It returns `PAUSED` if that participant is away or has left.

## Give devices roles

Suppose some devices are screens on the wall and others control them. Each app says what it wants to be. The host decides and puts the device into a group.

```ts title="shared.ts"
import { createClient } from "@connkit/sdk";

export type Role = "display" | "controller";
export interface Wall {
  input: { role: Role; show: { scene: number } };
  output: {
    /** To one device, so that it knows what it is. */
    assigned: { role: Role };
    /** To displays only. */
    scene: { scene: number };
    /** To controllers only. */
    displays: { online: number };
  };
}

export const app = createClient<Wall>({
  appId: "wall",
  validate: {
    input: {
      role(data) {
        if (data !== "display" && data !== "controller") throw new Error("Unknown role");
        return data;
      },
      show(data) {
        const { scene } = data as { scene?: unknown };
        if (!Number.isSafeInteger(scene)) throw new Error("Expected a scene number");
        return { scene: scene as number };
      },
    },
  },
});
```

```ts title="host.ts"
import type { Player } from "@connkit/sdk";
import { app, type Role, type Wall } from "./shared";

declare function approve(player: Player<Wall>, role: Role): boolean;

const room = await app.host();
let scene = 0;

const isIn = (player: Player<Wall>, role: Role) => player.groups.includes(role);

/** Everything a device of this role needs, whether it is new or was away. */
function sync(player: Player<Wall>): void {
  if (isIn(player, "display")) player.send("scene", { scene });
  if (isIn(player, "controller")) player.send("displays", { online: countDisplays() });
}
const countDisplays = () => [...room.players.values()].filter((player) => player.online && isIn(player, "display")).length;
const report = () => room.group("controller").send("displays", { online: countDisplays() });

room.on("role", async (player, role) => {
  if (role === "controller" && !approve(player, role)) return;
  try {
    await room.removeFromGroup(role === "display" ? "controller" : "display", player);
    await room.addToGroup(role, player);
  } catch (error) {
    return console.warn(error); // For instance, they left in the meantime.
  }
  player.send("assigned", { role });
  sync(player);
  report();
});

room.on("show", (player, next) => {
  if (!isIn(player, "controller")) return; // Groups do not restrict who can send.
  scene = next.scene;
  room.group("display").send("scene", { scene });
});

room.onPresence((player, link) => {
  if (link === "online") sync(player);
  report();
});
room.onLeave(report);
```

The display. This one is a web page that takes the code from its address:

```ts title="display.ts"
import { app } from "./shared";

declare function draw(scene: number): void;

const code = new URLSearchParams(location.search).get("code") ?? "";
const device = (await app.resume(code)) ?? (await app.join(code));
device.on("scene", ({ scene }) => draw(scene));

const ask = () => void device.send("role", "display");
ask();
device.onConnection((state) => {
  if (state === "online") ask();
});
device.onHostChange((online) => {
  if (online) ask();
});
```

Three rules in this code apply to every use of groups:

- **Groups decide who receives, not who may send.** Any participant can send any input. Check `player.groups` in the listener, as `show` does.
- **A role that a device asks for is only a request.** Anyone can claim to be a controller. Let the person at the host approve it, or give the role by other means, when it matters.
- **Participants are not told their groups.** `Participant` has no list of them. Send a message if the app should know, as `assigned` does.

## How membership works

`addToGroup` and `removeFromGroup` resolve once the relay has confirmed the change. `player.groups` then shows it.

- After `await room.addToGroup("display", player)`, the next message to the group reaches the player.
- After `await room.removeFromGroup("display", player)`, nothing that you send to the group from then on reaches them. Await it before you send something they must not see.
- Without `await` you do not know that the change has happened. It can wait for a lost connection to come back, or fail.

Membership belongs to the participant's place in the room:

| Event | Membership |
| --- | --- |
| They reconnect, or resume after a reload | Kept |
| The host resumes after a reload, or another device takes over | Kept, and in `player.groups` at once |
| The relay restarts with `--data` | Kept |
| They leave, are kicked, or stay away for more than 90 seconds | Gone. If they join again they are someone new with a new ID. |

A participant can be in up to 16 groups. One more rejects with `FULL`. Group names have up to 64 bytes, and you do not have to create a group before using it. Adding someone twice, or removing someone who is not in the group, succeeds and changes nothing.

Sending to a group without members is not an error and returns `SENT`. That also hides a typing mistake, so keep group names in constants.

## Bring returning members up to date

A group message is not stored. Whoever was away when it was sent never gets it, even though they are still in the group. Send the current data again on `onPresence` with `online`, as `sync` does above.

`onPresence` is not called for participants who were already in the room when the host started with `resumeHost` or `adopt`. Go through `room.players` once in that case.

## Keep secrets out of public state

`setState` sends the same data to every participant. There is no private part: a field that your app does not display has still been sent to every device, where anyone can read it, for example in the browser's developer tools.

| Data | Where it belongs |
| --- | --- |
| What everyone may see | `setState` |
| One participant's secret, such as a hand of cards | `player.send`, sent again when they come back |
| A team's secret | `room.group(team).send`, sent again to each member who comes back |
| What only the host may know, such as the solution | A variable in the host app, and the [checkpoint](/docs/guides/take-over-a-room/) |

Build the public state field by field instead of copying your whole data and deleting the secret parts. A field that you add later then stays private until you publish it on purpose:

```ts
const publicView = (game: Game) => ({
  round: game.round,
  seats: game.seats.map(({ name, score, hand }) => ({ name, score, cards: hand.length })),
});
await room.setState(publicView(game));
```

The [cards example](https://github.com/ConnKit/connkit/tree/main/examples/cards/src) does this, with private hands and a group for everyone at the table.

:::caution
If the host app is on a projector, everything it shows is public too. Keep a hand, a solution or a [recovery code](/docs/guides/take-over-a-room/#get-a-recovery-code) off that screen, or behind a button.
:::

## Ask a question to a group

Polls and collections take a group as their target. Only members can see and answer them:

```ts
const poll = await room.createPoll({
  target: { group: "jury" },
  prompt: "Who wins?",
  choices: ["Ada", "Bob"],
  durationMs: 60_000,
});
```

Someone who is added while the question is open gets it then. Someone who is removed can no longer answer, and their app gets `onCollectionEnd` with the reason `revoked`.

## Next steps

- [Polls and answers](/docs/guides/polls-and-answers/) collects responses from a group or everyone.
- [Handle disconnects](/docs/guides/handle-disconnects/) covers catching up in full.
- [Host room reference](/docs/reference/host-room/) has every signature.
