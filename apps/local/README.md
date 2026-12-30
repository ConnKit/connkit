# @connkit/server

`connkit serve <folder>` runs a relay and serves static apps from one process. Run `connkit --help` for options.

See [how to run it on a local network](../../docs/local-deployment.md) for Wi-Fi, certificates and `--data`.

By default it holds rooms in memory, and restarting it ends them. With `--data <file>` it keeps them in SQLite: an acknowledged checkpoint, state or answer is on disk, and rooms continue after a restart. One process at a time can use a file. Every commit waits for the drive, and the relay does nothing else meanwhile, so a slow drive also delays the time at which buzzer presses are stamped. `--stats` reports it as `commitMs`.

These limits apply, and exceeding one refuses or disconnects the client responsible instead of growing memory:

| Limit | Value |
| --- | --- |
| Rooms | 64 |
| Players per room | 100 by default, up to 250 when the host asks |
| TCP connections, WebSockets, WebSockets without a hello | 1024, 512, 128 |
| Time to say hello, life of a ticket | 5 s, 30 s |
| Silence before a socket is dropped | 30 s |
| Seat kept for a disconnected player, room kept for its host | 90 s, 15 min |
| Time for a new host to be ready before another may take over | 2 min |
| Incoming frame, event data, HTTP body | 17 KiB, 16 KiB, 4 KiB |
| Checkpoint, public state, frame from a host | 256 KiB, 32 KiB, 260 KiB |
| Groups per player | 16 |
| Polls and collections per room | 8 open, 1,000 in all, 16 MiB of answers, deleted 30 min after they close |
| Undelivered data per socket, for all sockets | 512 KiB or 2 s, 64 MiB |
| Messages from a player, from a host | 20/s with bursts of 40, 200/s with bursts of 400 |
| Delivered by a host in one room | 8 MiB/s with bursts of 16 MiB |

With `--stats` it prints one line of JSON every 10 seconds: queued bytes and their peak, sockets dropped and why, relay and event loop delay, refused messages and the slowest measured round trip. It contains totals only, no codes, members or messages.

The limits are starting points and have not been load tested. Nothing limits how many rooms or seats one address may take, so do not expose this server to the internet.
