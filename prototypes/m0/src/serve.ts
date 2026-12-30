import { resolve } from "node:path";
import { parseArgs } from "node:util";
import type { RelayOptions } from "./shared/options.ts";
import { systemClock, systemIds } from "./shared/ports.ts";

const { values } = parseArgs({
  options: {
    adapter: { type: "string", default: "ws" },
    host: { type: "string", default: "127.0.0.1" },
    port: { type: "string", default: "0" },
    static: { type: "string" },
    heartbeat: { type: "string" },
  },
});
const options: RelayOptions = {
  clock: systemClock(),
  ids: systemIds(),
  ...(values.static ? { staticDir: resolve(values.static) } : {}),
  ...(values.heartbeat ? { heartbeatMs: Number(values.heartbeat) } : {}),
};
// Imported on demand so neither prototype pays for the other's modules.
const start = values.adapter === "colyseus"
  ? (await import("./colyseus/relay.ts")).startColyseusRelay
  : (await import("./ws/relay.ts")).startWsRelay;
const relay = await start(options, Number(values.port), values.host);
console.log(JSON.stringify({ ready: true, adapter: values.adapter, host: values.host, port: relay.port }));

// Used by the measurement script through an IPC channel.
process.on("message", (message) => {
  if (message === "memory") {
    for (let i = 0; i < 4; i++) globalThis.gc?.();
    process.send?.(process.memoryUsage());
  }
  if (message === "cpu") process.send?.(process.cpuUsage());
});
for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.on(signal, () => void relay.close().finally(() => process.exit(0)));
}
