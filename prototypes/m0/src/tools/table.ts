import { readFile } from "node:fs/promises";
import { m0 } from "./paths.ts";

/** Prints the measurement table used in ADR 0001 from the recorded results. */
const r = JSON.parse(await readFile(m0("results/measurements.json"), "utf8"));
const kb = (bytes: number) => (bytes >= 1e6 ? `${(bytes / 1e6).toFixed(1)} MB` : `${(bytes / 1e3).toFixed(1)} kB`);
const range = (rows: any[], pick: (row: any) => number, unit: string) => {
  const values = rows.map(pick).toSorted((a, b) => a - b);
  const [low, high] = [values[0]!, values.at(-1)!];
  return low === high ? `${low} ${unit}` : `${low}–${high} ${unit}`;
};
const both = (label: string, cell: (adapter: "ws" | "colyseus") => string) => `| ${label} | ${cell("ws")} | ${cell("colyseus")} |`;
const sdk = { ws: r.clientBundleBytes.ws, colyseus: r.clientBundleBytes.colyseusSdk };
const env = r.environment;

console.log([
  "| | ws | Colyseus |",
  "| --- | --- | --- |",
  both("Browser client, minified (gzip)", (a) => `${kb(sdk[a].minified)} (${kb(sdk[a].gzip)})`),
  `| Codec alone, without the Colyseus SDK | Not needed | ${kb(r.clientBundleBytes.colyseusHandWrittenCodecOnly.minified)} (${kb(r.clientBundleBytes.colyseusHandWrittenCodecOnly.gzip)}) |`,
  both("Relay dependencies, installed", (a) => `${r.serverInstall[a].packages} ${r.serverInstall[a].packages === 1 ? "package" : "packages"}, ${kb(r.serverInstall[a].bytes)}`),
  both("Relay as one offline file, minified", (a) => kb(r.lanSingleFile[a].minified)),
  both("Prototype lines: relay, translation, browser client", (a) => `${r.codeLines[a].server}, ${r.codeLines[a].translation}, ${r.codeLines[a].browserClient}`),
  both("Median startup", (a) => `${r.startupMs[a].median} ms`),
  both("Retained heap per room with its host", (a) => range(r.memory[a], (t) => t.heapKiBPerHostOnlyRoom, "KiB")),
  both("Retained heap per participant", (a) => range(r.memory[a], (t) => t.heapKiBPerParticipant, "KiB")),
  both("Input to host over loopback, p50", (a) => range(r.latency[a], (t) => t.inputMs.p50, "ms")),
  both("Input to host over loopback, p99", (a) => range(r.latency[a], (t) => t.inputMs.p99, "ms")),
  both("Relay CPU for that load", (a) => range(r.latency[a], (t) => t.serverCpuMs, "ms")),
  both("Input payload on the wire", (a) => `${r.wireBytes.inputFromParticipant[a === "ws" ? "jsonText" : "colyseus"]} B`),
  "",
  `${env.cpu}, ${env.cores} cores, ${env.memoryGiB} GiB, Linux ${env.kernel}, Node ${env.node}, ws ${env.dependencies.ws}, @colyseus/core ${env.dependencies["@colyseus/core"]}, @colyseus/sdk ${env.dependencies["@colyseus/sdk"]}. Ranges cover all trials.`,
].join("\n"));
