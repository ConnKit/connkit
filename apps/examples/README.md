# Live examples

This workspace app packages the four [examples](../../examples) for Cloudflare
Workers, and a redirect from <https://examples.connkit.dev/> to their
[overview](../docs/src/content/docs/docs/examples.md) in the documentation. The build
uses the SDK from the same checkout and adds the relay URL and app ID to each
host and join page. To play locally, use the commands in the
[examples guide](https://connkit.dev/docs/examples/#run-them-yourself).

From the repository root, with Node 24 or later and pnpm 12:

```sh
pnpm install --frozen-lockfile
pnpm exec turbo run build --filter=@connkit/examples
pnpm --filter @connkit/examples run deploy --dry-run
```

The build writes one folder per Worker in `dist/`, with static files, headers
and a Wrangler config. [`samples.json`](samples.json) lists the apps and the
address of the overview. A new one also has to be registered at the relay as
`example-<name>`, with its address as the origin.

The [Examples site workflow](../../.github/workflows/examples.yml) builds and
dry-runs deployments on pull requests. It publishes on pushes to `main` and
can be dispatched from `main`. The publish job reads `CLOUDFLARE_API_TOKEN`
and `CLOUDFLARE_ACCOUNT_ID` from the GitHub environment named `examples`.
