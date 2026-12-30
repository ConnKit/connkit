import { cp, rm } from "node:fs/promises";
import { build } from "esbuild";

await rm("dist", { recursive: true, force: true });
await build({
  entryPoints: { host: "src/host.tsx", "join/player": "src/player.tsx" },
  outdir: "dist", bundle: true, minify: true, format: "esm", target: "es2022", jsx: "automatic",
  define: { "process.env.NODE_ENV": '"production"' },
});
await cp("src/host.html", "dist/index.html");
await cp("src/player.html", "dist/join/index.html");
await cp("src/style.css", "dist/style.css");
