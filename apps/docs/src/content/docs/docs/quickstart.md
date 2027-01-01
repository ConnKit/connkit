---
title: Quickstart
description: Run a ConnKit app on your laptop and join it from a second tab or a phone.
---

Run the buzzer example, then connect a second device to it.

## Before you start

Install these:

- [Node.js](https://nodejs.org/) 24 or later
- [pnpm](https://pnpm.io/installation) 12
- Git

## Start the example

ConnKit is not on npm yet, so you run it from the repository.

```sh
git clone https://github.com/ConnKit/connkit.git
cd connkit
pnpm install --frozen-lockfile
pnpm buzzer
```

The command builds the example, starts the relay and prints the address of the host page. By default that is `http://localhost:4000/`.

## Connect a second tab

1. Open the host page. It shows a room code and a join link.
2. Open the join link in a second tab, enter a name and join. The host page now lists one player.
3. Open a round on the host page, then press the buzzer in the other tab.

The host page shows who was first.

## Connect a phone

By default only your laptop can connect. `--lan` opens the relay to every device on your network, without encryption, so use a network you trust.

1. Stop the server with Ctrl+C and start it again:

   ```sh
   pnpm buzzer --lan
   ```

2. Open the new host page on the laptop.
3. Scan its QR code with a phone on the same network.

If the phone cannot connect, see [Run a relay](/docs/self-hosting/relay/#phones-cannot-connect).

## Try what happens when a connection drops

Reload the player page, or turn the phone's Wi-Fi off and on. The same player comes back. Reload the host page, and the same room continues. ConnKit restores the connection. The example restores what it shows.

## Next steps

- [Build a buzzer](/docs/tutorials/buzzer/) from two empty pages.
- Run `pnpm voting`, `pnpm suggestions` or `pnpm cards` to see the other examples.
