# @connkit/server

`connkit serve <folder>` runs a relay and serves static apps from one process. Run `connkit --help` for options.

It holds rooms in memory. Restarting it ends them. These limits apply, and exceeding one refuses or disconnects the client responsible instead of growing memory:

| Limit | Value |
| --- | --- |
| Rooms | 64 |
| Players per room | 100 by default, up to 250 when the host asks |
| TCP connections, WebSockets, WebSockets without a hello | 1024, 512, 128 |
| Time to say hello, life of a ticket | 5 s, 30 s |
| Silence before a socket is dropped | 30 s |
| Seat kept for a disconnected player, room kept for its host | 90 s, 15 min |
| Incoming frame, event data, HTTP body | 17 KiB, 16 KiB, 4 KiB |
| Undelivered data per socket, for all sockets | 512 KiB or 2 s, 64 MiB |
| Messages from a player, from a host | 20/s with bursts of 40, 200/s with bursts of 400 |
| Delivered by a host in one room | 8 MiB/s with bursts of 16 MiB |

With `--stats` it prints one line of JSON every 10 seconds: queued bytes and their peak, sockets dropped and why, relay and event loop delay, refused messages and the slowest measured round trip. It contains totals only, no codes, members or messages.

The limits are starting points and have not been load tested. Nothing limits how many rooms or seats one address may take, so do not expose this server to the internet.
