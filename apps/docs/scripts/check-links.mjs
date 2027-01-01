// Fails if a link, anchor, image or script in the built site leads nowhere. External links are not requested.
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";

const dist = new URL("../dist/", import.meta.url).pathname;
const site = "https://connkit.dev";
const pages = readdirSync(dist, { recursive: true }).filter((file) => file.endsWith(".html"));
if (pages.length === 0) throw new Error("The site has no pages. Build it first.");
// Code samples show markup of other pages, so they do not count.
const read = (file) => readFileSync(join(dist, file), "utf8").replace(/<pre[\s\S]*?<\/pre>/g, "").replace(/\sdata-code="[^"]*"/g, "");
const html = new Map(pages.map((file) => [file, read(file)]));
const ids = new Map([...html].map(([file, text]) => [file, new Set([...text.matchAll(/\sid="([^"]+)"/g)].map(([, id]) => id))]));
const unescape = (text) => text.replaceAll("&amp;", "&").replaceAll("&#38;", "&");

const broken = new Set();
for (const [file, text] of html) {
  const base = new URL(file.replace(/index\.html$/, ""), `${site}/`);
  for (const [, , raw] of text.matchAll(/\s(href|src)="([^"]*)"/g)) {
    const url = new URL(unescape(raw), base);
    if (url.origin !== site) continue;
    let path = decodeURIComponent(url.pathname).slice(1);
    if (path === "" || path.endsWith("/")) path += "index.html";
    const full = join(dist, path);
    if (!existsSync(full) || statSync(full).isDirectory()) broken.add(`${file}: ${raw} does not exist`);
    else if (url.hash && html.has(path) && !ids.get(path).has(decodeURIComponent(url.hash.slice(1)))) broken.add(`${file}: ${raw} has no such anchor`);
  }
}
for (const line of broken) console.error(line);
console.log(`${pages.length} pages checked, ${broken.size} broken links`);
process.exitCode = broken.size ? 1 : 0;
