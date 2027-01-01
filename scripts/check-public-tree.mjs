import { spawnSync } from "node:child_process";

// Use generic patterns so the guard itself introduces no private details.
const patterns = [
  String.raw`\b([[:alnum:]_.-]+/hosted|hosted repo(sitory)?)\b`,
  String.raw`\b10\.10\.[0-9]{1,3}\.[0-9]{1,3}\b`,
  String.raw`\b(proxmox|homelab|cloudflare[ -]+tunnel|haproxy)\b`,
];

const result = spawnSync("git", [
  "grep", "--untracked", "--exclude-standard", "-IilE",
  ...patterns.flatMap((pattern) => ["-e", pattern]),
  "--", ".", ":(exclude)scripts/check-public-tree.mjs",
], { encoding: "utf8" });

if (result.status === 0) {
  console.error("Possible private managed service details in these files:");
  console.error(result.stdout.trimEnd());
  process.exitCode = 1;
} else if (result.status !== 1 || result.stderr) {
  console.error("Could not scan the public tree.", result.error ?? result.stderr.trimEnd());
  process.exitCode = 1;
}
