# Real device checklist

What still has to be tried on physical phones and laptops. Automated tests cover emulated phones and desktop Chromium only.

**Keep this current.** A change whose behavior depends on a real device, browser, network or screen adds a row in the same pull request. Tick a row only after someone has done it on the devices named in the [log](#log). Untick it if a later change could affect the result. Milestones refer to the [implementation plan](implementation-plan.md).

## Setup

1. Connect a laptop and at least two phones to the same Wi-Fi. Use one iPhone with Safari and one Android phone with Chrome if possible.
2. Run `pnpm install`, then `pnpm buzzer --lan --stats`. For another example, stop that and run `pnpm cards`, `pnpm voting` or `pnpm suggestions` with the same options.
3. Open the printed host page on the laptop. If phones cannot connect, see the [README](../README.md#try-the-buzzer).

## Joining (M1)

These two close the M1 gate.

| Done | ID | Do | Expect |
| --- | --- | --- | --- |
| [ ] | J1 | Scan the QR code with two phones and join | Both appear on the host page |
| [ ] | J2 | Disconnect the router from the internet, keep the Wi-Fi on, reload every page and play a round | Everything loads and works |

## Recovery (M2)

Do each on iOS and on Android. "Same player" means that the host's player count does not grow and the name stays.

| iOS | Android | ID | Do | Expect |
| --- | --- | --- | --- | --- |
| [ ] | [ ] | R1 | Lock the phone for 10 s, then unlock it | Same player, ready for the next round within a few seconds |
| [ ] | [ ] | R2 | Lock it for 60 s | As R1. The host shows the player as away in between. |
| [ ] | [ ] | R3 | Lock it for 3 min | The seat is given up after 90 s. The phone says "This connection is no longer valid. Join again." and shows the form, with which it can join as a new player without a reload. If the browser discarded the page meanwhile, the form is there without that message. |
| [ ] | [ ] | R4 | Switch to another app for 30 s and come back | As R1 |
| [ ] | [ ] | R5 | Open several heavy tabs until the browser discards the game's tab, then return to it within 90 s | The page reloads as the same player |
| [ ] | [ ] | R6 | Turn Wi-Fi off for 15 s and on again | "Reconnecting…", then the same player. Note the time it took. |
| [ ] | [ ] | R7 | Move between two access points or bands of the same network, several times | Same player each time |
| [ ] | [ ] | R8 | Press the buzzer while Wi-Fi is off, then turn it on | That press never counts |
| [ ] | [ ] | R9 | Open the same player page in a second tab by duplicating it | The newest tab plays and the older one says the room was opened somewhere else. If the browser does not copy the tab's storage, the new tab asks for a name instead. Note which. |

| Done | ID | Do | Expect |
| --- | --- | --- | --- |
| [ ] | R10 | Reload the host page during an open round | Phones say "Waiting for the host…", the round is cancelled and the same room continues |
| [ ] | R11 | Close the laptop's lid for 30 s between rounds. The relay runs on it too, so everything stops. | Phones return as the same players, and the next round works |

## Timing (M2)

| Done | ID | Do | Expect |
| --- | --- | --- | --- |
| [ ] | T1 | Film two phones side by side in slow motion (240 frames/s) while a round opens, 10 times | Note the difference between the screens. No target is set yet. |
| [ ] | T2 | Repeat T1 with one iPhone and one Android phone, and with one phone far from the access point | As T1. Also note the round trip the host page shows. |
| [ ] | T3 | Play 10 rounds with "Allow for each phone's network delay" on, then choose "Save rounds" | Results look plausible to the players. Keep the file with the log entry. |

## A second host (M3)

Use a second laptop, or a tablet, on the same network. Run `pnpm cards --lan --data cards.db` on the **relay laptop**. Open the host page on both devices at the printed network address, not `localhost`. H1 to H5 need three devices besides the phones if the first host should not also run the relay.

| Done | ID | Do | Expect |
| --- | --- | --- | --- |
| [ ] | H1 | Host on laptop A, join with two phones, get a recovery code and deal. Let one phone play. Turn A's Wi-Fi off. After 30 s take over on laptop B. | Phones say that the game is paused, then go on without a reload. The played card still counts. Note how long the pause was. |
| [ ] | H2 | Continue H1: finish the game on B, then turn A's Wi-Fi on | A says that another device runs the game. B is not disturbed. |
| [ ] | H3 | As H1, but close A's lid instead, and open it after the takeover | As H2 |
| [ ] | H4 | Choose "Move to another device" on A and enter the code on B | The game continues on B with every hand unchanged |
| [ ] | H5 | Stop the relay with Ctrl+C in the middle of a trick, wait 20 s, start it with the same command | Phones and host return by themselves. Same players, cards and score. |
| [ ] | H6 | As H5, with the relay laptop restarted by holding its power button | As H5. This is the only test of what the drive keeps after a power loss. |
| [ ] | H7 | Lock one phone while hosts change, unlock it a minute later | It shows its own hand |
| [ ] | H8 | Read a recovery code from one screen and type it on a tablet or phone keyboard | Accepted at the first attempt, whatever the keyboard does with case and spaces |
| [ ] | H9 | As H5, with the player page open on a phone that has not joined. Stop the relay, enter the code there and start the relay again within 10 s. | The phone waits, then is in the room as one new player, without entering the code again |
| [ ] | H10 | With phones that show the game, not "Connecting…", stop the relay, end the room on the host page and start the relay again within 20 s. Keep the page open. | Within a minute, not after 15 min, phones say "This room has ended." A phone that was still connecting says the same, or "Nothing was found with that code or ID." if the relay had not answered it before it stopped. |

## Votes and suggestions (M3)

| Done | ID | Do | Expect |
| --- | --- | --- | --- |
| [ ] | V1 | `pnpm voting --lan`: turn a phone's Wi-Fi off, vote, turn it on | "Your vote will be sent", then the vote counts once |
| [ ] | V2 | Reload the host page while people vote | Votes stay and nobody has to vote again |
| [ ] | V3 | `pnpm suggestions --lan`: send text with emoji and line breaks from iOS and Android | The host shows it as typed |

## Encryption (M3)

Follow the [certificate steps](local-deployment.md#encrypt-the-connection).

| iOS | Android | ID | Do | Expect |
| --- | --- | --- | --- | --- |
| [ ] | [ ] | E1 | Join over HTTPS with a certificate for a real domain | No warning, and the game works |
| [ ] | [ ] | E2 | Join over HTTPS with a mkcert certificate after installing its root on the phone | As E1 |
| [ ] | [ ] | E3 | As E2 without installing the root | Note what the browser says, and whether the game works after continuing |

## Managed service (M4)

The service is deployed. Use the [examples](https://connkit.dev/docs/examples/), which allow 10 players in a room and 30 minutes. After a publishing change, use the deployed examples for C1 to C3. C5 needs a higher limit for its application first, and C4 a restart of the service.

| iOS | Android | ID | Do | Expect |
| --- | --- | --- | --- | --- |
| [ ] | [ ] | C1 | Join over mobile data, with the host on Wi-Fi, and play for 10 min | Works as on a local network. Note the round trip. |
| [ ] | [ ] | C2 | Change from Wi-Fi to mobile data during a game | Same player within a few seconds |
| [ ] | [ ] | C3 | Join from a network with a content filter, such as a school's or a company's | Note whether WebSockets get through |

| Done | ID | Do | Expect |
| --- | --- | --- | --- |
| [ ] | C4 | Restart the service during a round | Everyone returns by themselves. Note how long it took. |
| [ ] | C5 | Join with at least 20 phones on one venue Wi-Fi, which share one public address | Nobody is refused |
| [ ] | C6 | Sign in to the console on a phone and a laptop, change a limit and end a room | Readable, and works with a password manager |

## More than one node (M5)

Use a managed service test environment that supports room takeover. The [M5 results](results/m5.md) include the three checks below on one iPhone with Chrome. All three still need Android.

| iOS | Android | ID | Do | Expect |
| --- | --- | --- | --- | --- |
| [x] | [ ] | N1 | Kill the process that serves the room during a round, while another one runs | Same player in the same room by itself, without entering a code. Note how long it took. |
| [x] | [ ] | N2 | As N1, with the phone locked, and unlock it a minute later | As N1 |
| [x] | [ ] | N3 | As N1, with the player page open on a phone that has not joined. Enter the code right after the kill. | In the room within 30 s, once on the host page |

## Browsers and venue

| Done | ID | Do | Expect |
| --- | --- | --- | --- |
| [ ] | B1 | Host from Safari and from Firefox on a laptop, one round each | Works as in Chrome. Also take over a cards game from each. |
| [ ] | B2 | Join from Firefox on Android | Works as in Chrome |
| [ ] | B3 | Vote from two phones, change nothing, lock one and return | Totals are right, and the phone still shows its vote |
| [ ] | B4 | Join with as many phones as you can gather, on the venue's own Wi-Fi, for 30 min | No unexpected disconnects. Keep the `--stats` output. |

## Log

Newest first. Note failures too, and link an issue or a fix.

| Date | Commit | IDs | Devices, OS and browser versions, network | Result |
| --- | --- | --- | --- | --- |
| 2027-01-01 | `8fb4979` | N3 | iPhone, latest iOS, Chrome. The host was a laptop browser. | Passed after the fix in #16. One submit, in 21.6 s after the kill, one player. Another relay had taken the room over after 15.8 s. |
| 2027-01-01 | `10ddf1d` | N3 | As above | Failed. `join` gave up after about 20 s and the code had to be submitted again. In 28.8 s after the kill, one player. Fixed in #16. |
| 2027-01-01 | `10ddf1d` | N1, N2 | As above, with a laptop browser tab as the second player | Passed. Same players, without the code. Another relay had taken the room over after 15.1 s (N1) and 14.7 s (N2). |
