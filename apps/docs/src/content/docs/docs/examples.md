---
title: Examples
description: Four small apps that show events, polls, written answers and recovery, live and as source code.
---

Open one on a big screen, then scan its code with a phone to join. A second browser tab works too.

| Open it | What it does | Read it for |
| --- | --- | --- |
| [Buzzer](https://buzzer.examples.connkit.dev/) | The first valid press wins a round | [Typed events, validation, timing](#buzzer) |
| [Voting](https://voting.examples.connkit.dev/) | The audience picks from a list, the host shows the result | [Polls, public state](#voting) |
| [Suggestions](https://suggestions.examples.connkit.dev/) | The audience writes, the host reads and shows one answer | [Written answers in pages](#suggestions) |
| [Cards](https://cards.examples.connkit.dev/) | A card game with hidden hands that a second host can take over | [Private messages, checkpoints, React](#cards) |

The live examples are published from the ConnKit repository on each push to `main`. Each build uses the SDK from the same commit.

They run on a small shared plan: a room holds at most 10 players and ends after 30 minutes. If a room cannot be opened, try again later.

Each example is a web app of two static pages without server code, one for the host and one for participants. ConnKit itself is not limited to web pages. [Use it in Node.js](/docs/installation/#use-it-in-nodejs) has a small host without one. For apps that are not games, the tutorials build a [remote control](/docs/tutorials/remote-control/), [screens in sync](/docs/tutorials/screens-in-sync/) and a [shared list](/docs/tutorials/shared-list/).

## Run them yourself

Do the [quickstart](/docs/quickstart/) once to get the repository and its dependencies. Then, in the root of the repository:

```sh
pnpm buzzer
pnpm voting
pnpm suggestions
pnpm cards
```

Each command builds one example and serves it at `http://localhost:4000/`. Stop it with Ctrl+C before you start the next, or give the next another port with `--port 4001`. Options go at the end and are those of the [connkit command](/docs/self-hosting/cli/):

| Command | Effect |
| --- | --- |
| `pnpm voting --lan` | Phones on the same network can join, without encryption |
| `pnpm cards --data rooms.db` | Rooms continue after you restart the relay |

## Buzzer

The host opens a round, and every phone enables its button at the same moment. The host page decides the winner from the order and the time in which the relay received the presses.

- **Events in both directions**, each with a validator: [`game.ts`](https://github.com/ConnKit/connkit/blob/main/examples/buzzer/src/game.ts)
- **The rules as one pure function**, which can replay a saved round: [`round.ts`](https://github.com/ConnKit/connkit/blob/main/examples/buzzer/src/round.ts)
- **Scheduled opening** with `clock.at`: [`player.ts`](https://github.com/ConnKit/connkit/blob/main/examples/buzzer/src/player.ts)
- **`room.mark`** to know that no earlier press is still on its way: [`host.ts`](https://github.com/ConnKit/connkit/blob/main/examples/buzzer/src/host.ts)

An option lets the host allow for each phone's network delay, with ties when two presses are too close to call. [Make timing fair](/docs/guides/fair-timing/) explains that. To start smaller, [build a buzzer](/docs/tutorials/buzzer/) yourself.

[Open the buzzer](https://buzzer.examples.connkit.dev/) or read the [source of the buzzer](https://github.com/ConnKit/connkit/tree/main/examples/buzzer).

## Voting

The host asks a question with 2 to 12 choices, watches the count and closes the vote. Votes go to the relay, which counts them. The host page asks for totals once a second, which costs the same for 5 votes as for 5,000.

- **`createPoll`, `results` and `close`** on the host: [`host.ts`](https://github.com/ConnKit/connkit/blob/main/examples/voting/src/host.ts)
- **`onCollection` and `submit`** on the phone: [`player.ts`](https://github.com/ConnKit/connkit/blob/main/examples/voting/src/player.ts)
- **The final result as public state**, so that people who join later see it too

Reload the host page during a vote. Voting goes on meanwhile, and the page finds the open poll again.

[Open the voting example](https://voting.examples.connkit.dev/) or read the [source of the voting example](https://github.com/ConnKit/connkit/tree/main/examples/voting).

## Suggestions

Everyone can send up to five written answers to a question. The relay keeps them, and the host reads them in pages and picks one to show on every phone.

- **`createCollection` and `pages`**, reading only what is new: [`host.ts`](https://github.com/ConnKit/connkit/blob/main/examples/suggestions/src/host.ts)
- **Text from strangers**, which is checked, shown as text and reaches other screens only when the host chooses it

[Open the suggestions example](https://suggestions.examples.connkit.dev/) or read the [source of the suggestions example](https://github.com/ConnKit/connkit/tree/main/examples/suggestions).

## Cards

Everyone plays a card face down, and the highest takes the trick. Each phone gets only its own hand, which stays hidden from the others because the host sends it to that phone alone.

- **Public state and private messages** side by side: [`app.ts`](https://github.com/ConnKit/connkit/blob/main/examples/cards/src/app.ts)
- **Save first, then tell**: every change is in a checkpoint before a player hears of it, in [`dealer.ts`](https://github.com/ConnKit/connkit/blob/main/examples/cards/src/dealer.ts)
- **React** through `@connkit/react`: [`host.tsx`](https://github.com/ConnKit/connkit/blob/main/examples/cards/src/host.tsx)

To try a takeover, deal a game, get a recovery code from the host page and close that page. Open the host page in another tab, enter the room code and the recovery code, and take over. The relay may need up to 30 seconds to notice that the first host is gone. [Take over a room](/docs/guides/take-over-a-room/) describes the calls behind it.

[Open the card game](https://cards.examples.connkit.dev/) or read the [source of the card game](https://github.com/ConnKit/connkit/tree/main/examples/cards).

## Next steps

- [Installation](/docs/installation/) sets up a project of your own.
- [Build a remote control](/docs/tutorials/remote-control/) is the shortest tutorial, and not a game.
