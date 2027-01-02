# @connkit/server

> **Beta.** Names, limits and behaviour can [still change](https://connkit.dev/docs/project/status/).

The `connkit` command. It runs a relay, and serves web apps to go with it, from one process on your own computer. It needs no internet connection.

```sh
connkit serve <folder> --lan --data rooms.db
```

`<folder>` has the host page as `index.html` and the page for participants as `join/index.html`. Apps without web pages use the same relay. Then the folder can be empty.

| Option | Meaning |
| --- | --- |
| `--port <number>` | Port to listen on, 4000 by default |
| `--lan` | Accept connections from other devices on the network, without encryption unless there is a certificate |
| `--address <host>` | With `--lan`, the address or name to show in links and QR codes |
| `--data <file>` | Keep rooms in this SQLite file, so that they survive a restart. Otherwise they are in memory. |
| `--cert <file>`, `--key <file>` | Serve HTTPS with this certificate |
| `--limit <name>=<value>` | Change one of the [limits](https://connkit.dev/docs/self-hosting/limits/), such as `--limit rooms=100`. Repeat it for more. `--help` lists them. |
| `--stats` | Print load, queue and timing figures every 10 seconds |

In the repository, before the package is on npm: `pnpm build`, then `node apps/local/dist/cli.js serve <folder>`.

**Do not expose it to the internet.** Nothing limits how many rooms or seats one address may take, and its [limits](https://connkit.dev/docs/self-hosting/limits/) have not been load tested.

- [Run a relay](https://connkit.dev/docs/self-hosting/relay/)
- [Every option, and the output](https://connkit.dev/docs/self-hosting/cli/)
- [Local network](https://connkit.dev/docs/self-hosting/local-network/) and [HTTPS](https://connkit.dev/docs/self-hosting/https/)
- [Restarts](https://connkit.dev/docs/self-hosting/restarts/)

Copyright 2026 Matthew McCaskill. Licensed under [AGPL-3.0-only](LICENSE). Apps that you serve with it or connect to it [keep their own licence](https://connkit.dev/docs/project/licence/).
