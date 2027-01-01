---
title: Run a relay
description: Serve your pages and the relay from one local process.
---

Build your static files with the host page at `dist/index.html` and the page for other devices at `dist/join/index.html`. From the ConnKit checkout, run:

```sh
pnpm build
node apps/local/dist/cli.js serve /path/to/your-app/dist --lan --port 4000
```

Leave out `--lan` to accept connections from this computer only.

## Phones cannot connect

1. Use the printed network address on the phone. `localhost` leads back to the phone itself.
2. If the laptop has several addresses, choose one with `--address`.
3. Check that the firewall allows the port. Guest Wi-Fi can keep devices apart. Try a hotspot.

[Run it on a local network](https://github.com/ConnKit/connkit/blob/main/docs/local-deployment.md) covers certificates and restarts.
