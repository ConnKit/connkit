// Type checks the code in the documentation against the built packages.
// A `ts` or `tsx` block with a title is a file. Blocks with the same title on a page belong to one file, in order.
// Usage: node scripts/check-snippets.mjs [folder]
// Blocks without a title are fragments and are not checked. `nocheck` in the fence skips a titled one.
import { spawnSync } from "node:child_process";
import { mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

const root = new URL("..", import.meta.url).pathname;
const content = join(root, "src/content/docs");
/** Only pages whose path starts with this, for instance `docs/guides`. */
const only = process.argv[2] ?? "";
const out = join(root, ".snippets", only.replaceAll("/", "-") || "all");
rmSync(out, { recursive: true, force: true });

let count = 0;
for (const page of readdirSync(content, { recursive: true }).filter((file) => /\.mdx?$/.test(file) && file.startsWith(only))) {
  const files = new Map();
  for (const [, indent, meta, body] of readFileSync(join(content, page), "utf8").matchAll(/^([ \t]*)```(tsx?\b[^\n]*)\n([\s\S]*?)^\1```/gm)) {
    const title = /title="([^"]+\.tsx?)"/.exec(meta)?.[1];
    if (!title || /\bnocheck\b/.test(meta)) continue;
    const code = body.split("\n").map((line) => (line.startsWith(indent) ? line.slice(indent.length) : line)).join("\n");
    files.set(title, (files.get(title) ?? "") + code);
  }
  for (const [title, code] of files) {
    const file = join(out, page.replace(/\.mdx?$/, ""), title);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, /^(import|export)\b/m.test(code) ? code : `${code}\nexport {};\n`);
    count++;
  }
}
if (count === 0) throw new Error(`No code files found in pages that start with "${only}"`);
writeFileSync(join(out, "tsconfig.json"), JSON.stringify({
  compilerOptions: {
    target: "ES2024", module: "ESNext", moduleResolution: "bundler", lib: ["ES2024", "DOM", "DOM.Iterable"], types: [],
    strict: true, noEmit: true, skipLibCheck: true, jsx: "react-jsx", allowImportingTsExtensions: true,
  },
  include: ["**/*"],
}));
const { status, error } = spawnSync(join(root, "node_modules/.bin/tsc"), ["-p", out], { stdio: "inherit" });
if (error) throw error;
console.log(status === 0 ? `${count} code files checked` : `Errors in the ${count} code files. They are in ${out}`);
if (status === 0) rmSync(out, { recursive: true, force: true });
process.exitCode = status ?? 1;
