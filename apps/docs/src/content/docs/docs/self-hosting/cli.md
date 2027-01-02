---
title: Command line
description: Usage, options, output, signals and statistics of the connkit command.
---

```text
connkit serve <folder> [options]
```

Runs a relay and serves the static files in `<folder>` beside it. The folder is required and has to exist. For [apps without web pages](/docs/self-hosting/relay/#use-it-without-web-pages) it may be empty. `connkit` stands for `node apps/local/dist/cli.js` until ConnKit [is on npm](/docs/self-hosting/relay/#get-the-command).

In the repository, `pnpm buzzer`, `pnpm cards`, `pnpm voting` and `pnpm suggestions` build an example and run this command for it. They take the same options, for example `pnpm cards --lan`.

## Options

| Option | Default | Meaning |
| --- | --- | --- |
| `--port <number>` | 4000 | Port to listen on, for the relay and the files. 0 picks a free one. |
| `--lan` | Off | Accept connections from other devices. Listens on all IPv4 addresses instead of `127.0.0.1`. |
| `--address <host>` | The most likely network address | With `--lan`, the IPv4 address or name to show in links and the QR code. It does not change where the relay listens. |
| `--data <file>` | Memory | Keep rooms in this SQLite file, so that they [survive a restart](/docs/self-hosting/restarts/). Created if it does not exist. Its folder has to exist. |
| `--cert <file>` | None | Serve [HTTPS](/docs/self-hosting/https/) with this certificate chain in PEM form. Needs `--key`. |
| `--key <file>` | None | Private key of the certificate in PEM form. Needs `--cert`. |
| `--limit <name>=<value>` | [The defaults](/docs/self-hosting/limits/#change-a-limit) | Change a limit, such as `--limit rooms=100`. Repeat it for more. `--help` lists the names. |
| `--stats` | Off | Print a line of [figures](#statistics) every 10 seconds |
| `-h`, `--help` | | Print the usage and exit |

Without `--address`, the command looks for the computer's IPv4 addresses. Private ones, such as `192.168.…`, come first. Those of containers and VPNs come last.

[Limits](/docs/self-hosting/limits/#change-a-limit) has every name for `--limit`, and what higher values can cause.

## Output

With `--lan` and a `join/index.html` in the folder:

```text
Host page   http://localhost:4000/
Player page http://192.168.1.5:4000/join/

(QR code of the player page)

Other addresses: 172.18.0.1. Choose one with --address.
Open to every device on this network, without encryption. Use a network you trust.
Rooms are kept in rooms.db and continue after a restart.
2 earlier rooms are waiting for their hosts.
```

- `Host page` always shows `localhost`, also if the folder has no `index.html`. Other devices reach the same page at the network address, without `join/`.
- `Player page` and the QR code appear only if the folder has `join/index.html`. Without it, the command does not print the network address it chose.
- The QR code leads to the player page without a room code. Show a code for `room.joinUrl("join/")` on your host page to include it.
- The last line appears only with `--data`, if the file has rooms of an earlier run.

Room codes, names and messages are never printed. Failures to store something are, as errors on standard error.

## Exit

| Event | What happens | Exit code |
| --- | --- | --- |
| Ctrl+C (`SIGINT`) or `SIGTERM` | Stops in order. Connected devices get up to half a second to hear of it. In memory, every room ends with `CLOSED`. With `--data`, rooms stay in the file and devices try to reconnect. | 0 |
| The same signal again | Stops at once | 1 |
| The command cannot start | Prints why | 1 |

| Message | What to do |
| --- | --- |
| `Not a folder: … Has it been built?` | Build your app, or correct the path |
| `listen EADDRINUSE: address already in use …` | Another program has the port. Stop it, or choose one with `--port`. |
| `listen EACCES: …` | You may not use this port. Choose one above 1023. |
| `No network address found. …` | Connect to a network, or pass `--address` |
| `Not an IPv4 address or host name: …` | Give `--address` without `http://` and without a port |
| `--address only applies with --lan` | Add `--lan` |
| `--cert and --key belong together` | Give both |
| `There is no limit called …` | Use a name that `--help` lists. Rates have two, such as `hostRate.perSecond` and `hostRate.burst`. |
| `--limit …: expected a whole number … from … to …` | Give a value in this range |
| `The limit … may not be above …` | Change both limits |
| `Cannot read …` | Check the path and the permissions of the certificate or key |
| `Cannot keep rooms in …: … is in use by another relay` | Stop the other relay, or use another file |

## Statistics

With `--stats`, the command prints one JSON object per line, every 10 seconds. It holds totals only: no codes, IDs or messages. The other lines of the output are not JSON.

Counters start at 0 with the process. Durations are in milliseconds. A distribution is `{ count, p50, p99, max }`, where the percentiles are rounded up to steps such as 0.05, 0.1, 0.25, 0.5 and 1.

| Field | Meaning | Watch for |
| --- | --- | --- |
| `rooms` | Rooms now | 64 is the most, unless you changed it |
| `sockets` | Open WebSockets now | 512 is the most, unless you changed it |
| `relayDelayMs` | Distribution of the time from reading a message to queueing everything it caused | `p99` above a few milliseconds |
| `commitMs` | Distribution of the time to store a change. The relay does nothing else meanwhile. | High values with `--data`: the drive is slow, which also delays the time stamps of inputs |
| `notSaved` | Changes that could not be stored | Anything but 0. The reason is on standard error. |
| `eventLoopDelayMs` | `{ p99, max }` of how late the process gets to its work, since the start. It is measured in steps of 10 ms, so about 10 means idle. | Much higher values: the computer is overloaded |
| `resumes` | Times that a participant or host came back | Fast growth: poor Wi-Fi |
| `replaced` | Returns while the earlier connection still looked alive | |
| `silent` | Connections dropped after 30 s without a sign of life | |
| `adoptions` | Rooms taken over by another device | |
| `rateLimited` | Messages refused because their sender sent too many | Growth: an app sends too often |
| `byteLimited` | Messages refused because their sender sent too many bytes | Growth: an app saves or sends too much |
| `paused` | Times that the relay stopped reading from a connection, because [far too much](/docs/self-hosting/limits/#too-much-data) arrived | Growth: an app sends far too much, or ignores refusals |
| `egressLimited` | Messages and states of hosts refused because they came to too many bytes | |
| `hostAway` | Inputs refused because no host was ready | |
| `queue.bytes` | Bytes waiting to be sent, for all sockets | Steady growth |
| `queue.peakBytes`, `queue.peakSocketBytes` | The highest so far, for all sockets and for one | |
| `queue.oldestMs` | How long the oldest of them has been waiting | 2,000 is the most |
| `queue.dropped` | Sockets cut off for being slow: `size` and `age` for the limit of one socket, `total` for that of all | Anything but 0: devices that cannot keep up |
| `timing` | Round trips that the relay measured: `sockets` in a room, `measured` among them, and `slowestMs` or `null` | |

To keep only the figures:

```sh
connkit serve dist --stats | grep '^{' > stats.jsonl
```

## Related

- [Run a relay](/docs/self-hosting/relay/) explains the folder layout.
- [Limits](/docs/self-hosting/limits/) explains what happens beyond each of them.
