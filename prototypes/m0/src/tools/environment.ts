import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { cpus, release, totalmem } from "node:os";
import { m0 } from "./paths.ts";

const git = (...args: string[]) => execFileSync("git", args, { cwd: m0(), encoding: "utf8" }).trim();

/** Recorded with every result file. Nothing here identifies the machine or its user. */
export function environment() {
  const { dependencies, devDependencies } = JSON.parse(readFileSync(m0("package.json"), "utf8"));
  return {
    recordedAt: new Date().toISOString(),
    commit: git("rev-parse", "HEAD"),
    sourceModified: git("status", "--porcelain", "--", "src", "fixtures", "package.json", "pnpm-lock.yaml") !== "",
    cpu: cpus()[0]!.model, cores: cpus().length, memoryGiB: Math.round(totalmem() / 2 ** 30),
    kernel: release(), node: process.version, dependencies, devDependencies,
  };
}
