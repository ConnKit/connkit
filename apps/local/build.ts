import { chmod, rm } from "node:fs/promises";
import { build } from "esbuild";

await rm("dist", { recursive: true, force: true });
// Bundles the private packages so the published one depends only on public ones. SQLite stays in a chunk of its own,
// which is loaded only when it is used.
await build({
  entryPoints: ["src/cli.ts"], outdir: "dist", splitting: true, bundle: true, format: "esm", platform: "node", target: "node24",
  external: ["ws", "uqr"],
});
await chmod("dist/cli.js", 0o755);
