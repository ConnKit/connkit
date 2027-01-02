// Fails if the documentation leaves out something public, or names something that does not exist. It compares names and
// numbers only. Whether an explanation is right is for the author to check.
import { execFileSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { ERRORS, LIMITS } from "@connkit/protocol";
import { sidebar } from "../sidebar.mjs";

const repo = new URL("../../../", import.meta.url).pathname;
const content = join(repo, "apps/docs/src/content/docs");
const read = (path) => readFileSync(join(repo, path), "utf8");
const problems = [];
const pages = new Map(readdirSync(content, { recursive: true }).filter((file) => /\.mdx?$/.test(file)).map((file) => [file.replace(/(\/index)?\.mdx?$/, ""), readFileSync(join(content, file), "utf8")]));
const folder = (path) => [...pages].filter(([slug]) => slug.startsWith(path)).map(([, text]) => text).join("\n");
/** Everything in backticks or code blocks. */
const codeOf = (text) => [...text.matchAll(/```[\s\S]*?```|`[^`\n]+`/g)].map(([code]) => code).join("\n");
const names = (text, name) => new RegExp(`(?<![\\w$])${name.replace(/[.$-]/g, "\\$&")}(?![\\w$])`).test(text);
function expect(where, text, wanted, source) {
  for (const name of wanted) if (!names(text, name)) problems.push(`${where} does not mention \`${name}\` of ${source}`);
}

// Pages and navigation.
const listed = new Set(sidebar.flatMap(({ items }) => items));
for (const slug of pages.keys()) if (!listed.has(slug)) problems.push(`${slug} has no entry in sidebar.mjs`);
for (const slug of listed) if (!pages.has(slug)) problems.push(`sidebar.mjs lists ${slug}, which does not exist`);

// The SDK and the React bindings: what they export, and the public members of it.
const reference = codeOf(folder("docs/reference/"));
const exportsOf = (path) => [...read(path).matchAll(/export(?: type)? \{([^}]*)\}/g)].flatMap(([, list]) => list.split(",")).map((name) => name.trim().replace(/^type /, "").split(" as ").pop()).filter(Boolean);
expect("The SDK reference", reference, exportsOf("packages/sdk/src/index.ts"), "@connkit/sdk");
for (const file of ["rooms", "collections", "clock", "client"]) {
  const source = read(`packages/sdk/src/${file}.ts`).replace(/^export class RelayClock [\s\S]*?^\}/m, ""); // Not exported by the package.
  const members = [...source.matchAll(/^export (?:abstract )?(?:class|type) \w[\s\S]*?^\}/gm)].flatMap(([block]) => [...block.matchAll(/^  (?!private|protected|static|constructor|#)(?:readonly |async |get |abstract |\*)*([a-z]\w*)\??[(<:]/gm)].map(([, name]) => name));
  expect("The SDK reference", reference, new Set(members), `packages/sdk/src/${file}.ts`);
}
// Each object's members belong on its own page, and a heading such as `room.code` has to name a member that exists.
const sdk = ["rooms", "collections", "clock", "client"].map((file) => read(`packages/sdk/src/${file}.ts`)).join("\n");
/** The public members of a class or type, also inherited ones. */
function membersOf(type) {
  const [, parent, body] = new RegExp(`^(?:export )?(?:abstract )?(?:class|type|interface) ${type}\\b(?:<.*?>)?(?: extends (\\w+))?[^\\n]*\\{\\n([\\s\\S]*?)^\\}`, "m").exec(sdk) ?? [];
  if (!body) throw new Error(`${type} was not found in the SDK`);
  const own = [...body.matchAll(/^  (?!private|protected|static|constructor|#|\/|\*|\})(?:readonly |async |get |abstract |\*)*([a-z]\w*)\??(?:[(<:]| = )/gm)].map(([, name]) => name);
  return new Set([...(parent ? membersOf(parent) : []), ...own]);
}
const objects = { app: ["Client", "client"], room: ["HostRoom", "host-room"], player: ["Player", "host-room"], participant: ["Participant", "participant"], poll: ["Poll", "collections"], box: ["Box", "collections"], question: ["Question", "collections"], clock: ["Clock", "clock"] };
for (const [object, [type, page]] of Object.entries(objects)) {
  const text = pages.get(`docs/reference/${page}`) ?? "";
  const members = membersOf(type);
  expect(`reference/${page}`, codeOf(text), members, type);
  for (const [, name] of text.matchAll(new RegExp(`^#+ ${object}\\.(\\w+)`, "gm"))) if (!members.has(name)) problems.push(`reference/${page} has a heading for ${object}.${name}, which ${type} does not have`);
}
const react = codeOf(pages.get("docs/reference/react") ?? "");
expect("reference/react", react, [...read("packages/react/src/index.ts").matchAll(/^export (?:function|const|type) (\w+)/gm)].map(([, name]) => name).concat("Connection"), "@connkit/react");

// Error codes, each in a table row that says whether it is retryable.
const errors = pages.get("docs/reference/errors") ?? "";
const local = Object.fromEntries([...read("packages/sdk/src/errors.ts").matchAll(/^  ([A-Z_]+): \{ retryable: (true|false)/gm)].map(([, code, flag]) => [code, { retryable: flag === "true" }]));
for (const [code, { retryable }] of Object.entries({ ...ERRORS, ...local })) {
  const row = new RegExp(`^\\| \`${code}\` \\| (Yes|No) \\|`, "m").exec(errors)?.[1];
  if (row !== (retryable ? "Yes" : "No")) problems.push(`reference/errors: expected a row "| \`${code}\` | ${retryable ? "Yes" : "No"} |"`);
}

// The protocol.
const protocol = folder("docs/protocol/");
const frames = read("packages/protocol/src/frames.ts");
expect("The protocol reference", codeOf(protocol), new Set([...frames.matchAll(/\bop: ("[\w.]+"(?: \| "[\w.]+")*)/g)].flatMap(([, ops]) => [...ops.matchAll(/"([\w.]+)"/g)].map(([, op]) => op))), "frames.ts");
const limits = pages.get("docs/protocol/limits") ?? "";
for (const [name, value] of Object.entries(LIMITS)) {
  const [, number, unit] = new RegExp(`^\\| \`${name}\` \\| ([\\d,]+)( KiB)?`, "m").exec(limits) ?? [];
  const stated = Number(number?.replaceAll(",", "")) * (unit ? 1024 : 1);
  if (stated !== value) problems.push(`protocol/limits: expected ${value} for \`${name}\` of LIMITS in frames.ts`);
}
expect("The protocol reference", protocol, ["/v1/relay", "/v1/relay/host", "/v1/apps/{app}/rooms", "/v1/apps/{app}/joins", "/v1/apps/{app}/adoptions", "/v1/sessions/{id}/resume"], "http.ts");

// The command.
const flags = (text) => new Set([...text.matchAll(/(?<![\w-])--([a-z][\w-]*)/g)].map(([flag]) => flag));
const usage = /const USAGE = `([\s\S]*?)`/.exec(read("apps/local/src/cli.ts"))[1];
const cli = codeOf(pages.get("docs/self-hosting/cli") ?? "");
expect("self-hosting/cli", cli, flags(usage), "the connkit command");
for (const flag of flags(cli)) if (!flags(usage).has(flag)) problems.push(`self-hosting/cli mentions ${flag}, which connkit does not have`);
// Its limits, each with its default.
const help = execFileSync(process.execPath, [join(repo, "apps/local/dist/cli.js"), "--help"], { encoding: "utf8" });
const settings = [...help.slice(help.indexOf("\nLimits")).matchAll(/^  ([a-z][\w.]+) +(\d+(?:KiB|MiB)?) /gm)];
if (settings.length === 0) problems.push("connkit --help lists no limits");
const ownLimits = pages.get("docs/self-hosting/limits") ?? "";
for (const [, name, value] of settings) if (!ownLimits.includes(`| \`${name}\` | ${value} |`)) problems.push(`self-hosting/limits: expected a row "| \`${name}\` | ${value} |"`);
for (const [, name] of ownLimits.matchAll(/^\| `([a-z][\w.]+)` \|/gm)) if (!settings.some(([, known]) => known === name)) problems.push(`self-hosting/limits has ${name}, which connkit does not`);

// Scripts that a page tells the reader to run in the repository.
const scripts = JSON.parse(read("package.json")).scripts;
const builtIn = new Set(["install", "add", "exec", "dlx", "run", "pack", "create", "--filter"]);
for (const [slug, text] of pages) for (const [, block] of text.matchAll(/```(?:sh|bash)[^\n]*\n([\s\S]*?)```/g)) for (const [, name] of block.matchAll(/^\s*pnpm ([\w:-]+)/gm)) {
  if (!builtIn.has(name) && !scripts[name]) problems.push(`${slug} runs \`pnpm ${name}\`, which package.json does not have`);
}

// Options in the README of the command, and links of the Markdown files outside of the site, which has a check of its own.
const readmes = ["packages", "apps"].flatMap((folder) => readdirSync(join(repo, folder)).map((name) => `${folder}/${name}/README.md`));
const markdown = ["README.md", "AGENTS.md", "examples/README.md", "prototypes/m0/README.md", ".claude/skills/README.md", ...readmes, ...readdirSync(join(repo, "docs"), { recursive: true }).filter((file) => file.endsWith(".md")).map((file) => `docs/${file}`)];
for (const file of markdown.filter((path) => existsSync(join(repo, path)))) for (const [, link] of read(file).matchAll(/\]\(([^)\s]+)\)/g)) {
  const path = link.split("#")[0];
  const page = /^https:\/\/connkit\.dev\/(docs\/.*?)\/?$/.exec(path)?.[1];
  if (page && page !== "docs/" && !pages.has(page)) problems.push(`${file} links to ${path}, which does not exist`);
  if (path && !/^[a-z]+:/i.test(path) && !existsSync(join(repo, dirname(file), decodeURIComponent(path)))) problems.push(`${file} links to ${path}, which does not exist`);
}

expect("apps/local/README.md", read("apps/local/README.md"), [...flags(usage)].filter((flag) => flag !== "--help"), "the connkit command");

for (const problem of problems) console.error(problem);
console.log(`${pages.size} pages compared with the code, ${problems.length} problems`);
process.exitCode = problems.length ? 1 : 0;
