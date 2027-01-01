import { chmod, rm } from "node:fs/promises";
import { build } from "esbuild";

await rm("dist", { recursive: true, force: true });
// Bundles the private packages so the published one depends only on public ones. SQLite stays in a chunk of its own,
// which is loaded only when it is used.
await build({
  entryPoints: ["src/cli.ts"], outdir: "dist", splitting: true, bundle: true, format: "esm", platform: "node", target: "node24",
  external: ["ws", "uqr"],
  banner: { js: "// Copyright 2026 Matthew McCaskill. SPDX-License-Identifier: AGPL-3.0-only" },
});
await chmod("dist/cli.js", 0o755);
