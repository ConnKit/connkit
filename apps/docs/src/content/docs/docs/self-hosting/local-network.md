---
title: Local network
description: Prepare an event on your own Wi-Fi, and find out why a device cannot connect.
---

One laptop runs the relay. Phones and other devices connect to it over Wi-Fi. This page describes an event with a web app that the relay serves. For programs without web pages, the same advice on networks applies, and they use the relay's address as their `endpoint`. Nothing needs the internet once it is installed.

```sh
connkit serve dist --lan --data rooms.db
```

`connkit` stands for the command from [Run a relay](/docs/self-hosting/relay/#get-the-command). To try this with an example from the repository, run `pnpm cards --lan --data rooms.db`.

:::note
Local-network tests have used simulation and desktop Chromium. The phone recovery checks with Chrome on one iPhone used the managed service. Local-network checks on physical phones are still open. Try your app with the phones and the router you will use.
:::

## Before an event

1. Use a router you control, or a phone hotspot. Connect the relay laptop by cable if you can.
2. Keep the laptop awake: plug it in and turn off sleep, also for a closed lid.
3. Start the relay and check that the printed player address opens on a phone.
4. Open the host page at the network address, for example `http://192.168.1.5:4000/`, and not at `localhost`. The page then also works from another device, and `localhost` means a different computer on each.
5. Decide who can take over if the host device fails. Open the host page on a second laptop, get a [recovery code](/docs/guides/take-over-a-room/) from the first and write it down where participants cannot see it. Your app has to offer this. The `cards` example does.
6. Turn on `--data` so that rooms [survive a restart](/docs/self-hosting/restarts/) of the relay.
7. Decide whether you need [encryption](/docs/self-hosting/https/). Without it, anyone on the network can read along.

If the relay laptop also shows the host page, losing it stops everything. Run the relay on a separate machine to be able to lose the host.

Participants reach the relay by the address in the link. If the laptop gets another address, links, open pages and programs with the old `endpoint` stop working. Reserve its address in the router.

## When devices cannot connect

First open the printed player address on the laptop itself. If that fails too, the relay is not running or not at this address.

| What you see | Likely cause | What to do |
| --- | --- | --- |
| The page does not load on any phone | The relay was started without `--lan` | Add it |
| | A firewall on the laptop | Allow incoming TCP connections on the port, 4000 unless changed with `--port` |
| | The address belongs to a VPN, container or other network | Compare it with the laptop's Wi-Fi address. Choose with `--address`. |
| | The access point keeps devices apart (*client* or *AP isolation*, common on guest networks) | Turn it off, or use another network or a hotspot |
| It loads on some phones only | They use mobile data or another Wi-Fi network | Connect them to the same network. Turn off mobile data if a phone prefers it because the Wi-Fi has no internet. |
| | The browser tried `https` first | Scan the code instead of typing the address. The address bar shows which one it opened. |
| A sign-in page appears | The network has a captive portal | Sign in on each phone first, or use another network |
| The page loads, but joining fails with `UNREACHABLE` | Your page sets `endpoint` to another origin | Leave it out, see [Pages from another origin](/docs/self-hosting/relay/#pages-from-another-origin) |
| | A proxy or content filter blocks WebSockets | Turn it off, or use [HTTPS](/docs/self-hosting/https/), which hides the traffic from most of them |
| Joining fails with `NOT_FOUND` | The code is from an earlier room, or the pages use different `appId`s | Use the code that the host page shows now |
| Joining fails with `BUSY` or `FULL` | A [limit](/docs/self-hosting/limits/) of the relay or the room | Ask for more seats with `maxPlayers`, up to 250 |
| Everything stops for a while | The laptop slept or changed networks | Keep it awake. If its address changed, start the relay again. Phones have to scan the new code. |
| A few phones drop out in a full room | Too many devices for the access point | Add access points, use 5 GHz, bring fewer devices per access point |

## What a phone does by itself

- In a browser, a locked phone or a page in the background loses its connection sooner or later. The page reconnects when it is shown again.
- The relay keeps a participant's seat for 90 seconds after it has noticed the loss, which takes up to 30 seconds. After that, the phone has to join again as someone new.
- While the host is away, nobody loses their seat. The room waits 15 minutes for its host.

## Next steps

- [HTTPS](/docs/self-hosting/https/) encrypts the connection.
- [Troubleshooting](/docs/guides/troubleshooting/) covers problems in your app.
- [Handle disconnects](/docs/guides/handle-disconnects/) shows what your app should do meanwhile.
