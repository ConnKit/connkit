import { cp, rm } from "node:fs/promises";
import { build } from "esbuild";

await rm("dist", { recursive: true, force: true });
await build({
  entryPoints: { host: "src/host.ts", "join/player": "src/player.ts" },
  outdir: "dist", bundle: true, minify: true, format: "esm", target: "es2022",
});
await cp("src/host.html", "dist/index.html");
await cp("src/player.html", "dist/join/index.html");
await cp("src/style.css", "dist/style.css");
