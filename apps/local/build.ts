import { chmod } from "node:fs/promises";
import { build } from "esbuild";

// Bundles the private core so the published package depends only on public ones.
await build({
  entryPoints: ["src/cli.ts"], outfile: "dist/cli.js", bundle: true, format: "esm", platform: "node", target: "node24",
  external: ["ws", "uqr"],
});
await chmod("dist/cli.js", 0o755);
