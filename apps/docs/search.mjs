import { spawnSync } from "node:child_process";
import { realpathSync } from "node:fs";
import { findPackageJSON } from "node:module";
import { dirname, join } from "node:path";
import { pathToFileURL } from "node:url";

/**
 * Whether the search index can be built here. Pagefind is a native program that older or virtual processors refuse to
 * run, and then it ends the build of Astro early without an error. CI must have it, so there this throws instead.
 */
export async function canIndex() {
  const starlight = findPackageJSON("@astrojs/starlight", import.meta.url);
  const pagefind = findPackageJSON("pagefind", pathToFileURL(realpathSync(starlight)));
  const { resolveBinaryPath } = await import(pathToFileURL(join(dirname(pagefind), "lib/resolveBinary.js")).href);
  const { status } = spawnSync(resolveBinaryPath(["pagefind_extended", "pagefind"]), ["--version"]);
  if (status === 0) return true;
  if (process.env.CI) throw new Error("Pagefind does not run on this machine, so the site would have no search");
  console.warn("Pagefind does not run on this processor. The site is built without search.");
  return false;
}
