import { cp, rm } from "node:fs/promises";
import { build } from "esbuild";
import { m0 } from "./paths.ts";

await rm(m0("dist"), { recursive: true, force: true });
for (const adapter of ["ws", "colyseus"]) {
  const outdir = m0("dist", adapter);
  await build({
    entryPoints: [m0("src/pages/host.ts"), m0("src/pages/player.ts")],
    outdir, bundle: true, format: "esm", minify: true, target: "es2022", platform: "browser",
    alias: { "#transport": m0(`src/client/${adapter}.ts`) },
  });
  for (const page of ["host.html", "player.html"]) await cp(m0("src/pages", page), `${outdir}/${page}`);
}
