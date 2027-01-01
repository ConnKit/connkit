import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";

// The relay. Everything else is Apache-2.0, so that apps can use it under any licence of their own.
const RELAY = ["apps/local", "packages/core", "packages/store-sqlite", "packages/transport"];
const TITLES = { "Apache-2.0": "Apache License", "AGPL-3.0-only": "GNU AFFERO GENERAL PUBLIC LICENSE" };

const packages = execFileSync("git", ["ls-files", "*package.json"], { encoding: "utf8" }).trim().split("\n")
  .map((file) => ({ folder: dirname(file), ...JSON.parse(readFileSync(file, "utf8")) }));
const relay = new Set(packages.filter(({ folder }) => RELAY.includes(folder)).map(({ name }) => name));
const wrong = [];
for (const { folder, name, license, files, dependencies = {}, peerDependencies = {} } of packages) {
  const expected = relay.has(name) ? "AGPL-3.0-only" : "Apache-2.0";
  if (license !== expected) wrong.push(`${folder}/package.json: "license" has to be "${expected}"`);
  // What is packed or has another licence than the repository needs the text beside it.
  const text = join(folder, "LICENSE");
  if ((files || expected !== "Apache-2.0") && !(existsSync(text) && readFileSync(text, "utf8").includes(TITLES[expected]))) wrong.push(`${text}: has to be the text of ${expected}`);
  if (expected === "Apache-2.0") {
    for (const used of Object.keys({ ...dependencies, ...peerDependencies })) if (relay.has(used)) wrong.push(`${folder}: is Apache-2.0 and must not depend on ${used}`);
  }
}
if (relay.size !== RELAY.length) wrong.push("scripts/check-licences.mjs: a folder of the relay is missing");
if (wrong.length > 0) {
  console.error(wrong.join("\n"));
  process.exitCode = 1;
}
