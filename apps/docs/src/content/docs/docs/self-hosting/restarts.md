---
title: Restarts
description: What survives when the relay stops, with rooms in memory and with --data, and how to handle the file.
---

By default the relay keeps rooms in memory, and they end with the process. With `--data <file>` it keeps them in an SQLite file and continues them after a restart, whether it was stopped or crashed.

```sh
connkit serve dist --lan --data rooms.db
```

`connkit` stands for the command from [Run a relay](/docs/self-hosting/relay/#get-the-command).

## Memory or a file

| | In memory | With `--data` |
| --- | --- | --- |
| The relay is stopped | Every device gets `CLOSED` in `onClose` | Devices report `reconnecting` and come back once the relay runs again |
| The relay crashes | Devices reconnect, then get `EXPIRED` | The same as if it was stopped |
| `room.durability` | `"memory"` | `"disk"` |
| The host device is lost | Another one can take over | Another one can take over |
| Cost | None | Every change that has to be stored waits for the drive |

## What survives

With `--data`, whatever the relay has confirmed is in the file. When `checkpoint`, `setState`, `addToGroup` or `submit` has resolved, a restart does not undo it.

| Survives | Is lost |
| --- | --- |
| Rooms and their codes | Messages on their way |
| Seats, with their IDs and groups | The code of a `transfer` if it was not used yet |
| Public state and the checkpoint | Waiting `mark` calls, which reject |
| Polls, boxes and their answers | The relay's time base |
| The recovery code | Measured round trips |

Time has these consequences:

- The [clock epoch](/docs/reference/clock/#clockstatus) changes. Functions that were planned with `clock.at` are cancelled when the device connects again. Until then they can still run, so cancel them yourself if they must not. Plan them again after `onConnection` says `online`.
- Polls and boxes close at the time of day at which they would have closed. If that passed while the relay was off, they close when it starts.
- `seq` of inputs starts again, with a higher `epoch`.

## Restart during an event

1. Stop the relay with Ctrl+C.
2. Start it again with the same file, port, address and scheme. Running apps try to reach the address they used before, so any other will not do.
3. Wait. Devices reconnect by themselves. They wait up to 8 seconds between attempts, so give them about 10.

Nobody has to reload or restart an app. A host that is still running also lets the room continue by itself. If the host was closed, it has to return with [`resumeHost`](/docs/reference/client/#appresumehost) or another device with [`adopt`](/docs/reference/client/#appadoptcode-credential).

After the start, the room waits 15 minutes for its host, and participants keep their seats while it waits. If the host was away already when the relay stopped, the 15 minutes have been running since then, also while the relay was off. A room whose time is over is deleted when the relay starts.

## The file

- **One relay at a time.** A second one with the same file refuses to start with `is in use by another relay`.
- **A local drive.** SQLite's locking does not work reliably on network shares.
- **Next to it** is a file whose name ends in `-wal` while the relay runs. It has the latest changes. An orderly stop puts them into the main file and removes it. After a crash it stays and is needed, so never delete it alone.
- **Copy it** only while the relay is stopped.
- **The folder** has to exist. The file is created.

:::caution
The file contains checkpoints, states and answers in readable form. Only your user account can open it. Secrets and recovery codes are stored as digests, so they cannot be read from it.
:::

A room's data is deleted from the file when the room ends, and answers 30 minutes after their poll or box has closed. The file itself stays. When you no longer need any of it, stop the relay and delete the file and any files next to it whose names start the same.

## When the drive is slow or full

The relay waits for the drive with each change and does nothing else meanwhile. A slow drive therefore also delays messages and the time stamps of inputs. `--stats` shows it as [`commitMs`](/docs/self-hosting/cli/#statistics).

If a state, a checkpoint, a group change, a kick, a recovery code or an answer cannot be stored, the caller gets `NOT_SAVED`, nothing changes, and the reason is printed on standard error. What the relay has to do anyway, such as releasing a seat, it does at once and stores later. Live messages continue.

A drive that confirms writes before they are safe can still lose the last ones in a power cut.

## Next steps

- [Take over a room](/docs/guides/take-over-a-room/) covers the loss of the host device.
- [State](/docs/concepts/state/) explains what belongs into a checkpoint and what into the public state.
- [Relay processes](/docs/concepts/relay-processes/) explains epochs.
