import { fork, type ChildProcess } from "node:child_process";
import { m0 } from "./paths.ts";
import type { Adapter } from "./plain.ts";

export type ServerProcess = { port: number; origin: string; startupMs: number; child: ChildProcess; stop(): Promise<void> };

/** One relay per process, because Colyseus' matchmaker is a process-wide singleton. */
export async function serve(adapter: Adapter, args: string[] = [], entry = m0("src/serve.ts"), execArgv: string[] = []): Promise<ServerProcess> {
  const host = args[args.indexOf("--host") + 1] && args.includes("--host") ? args[args.indexOf("--host") + 1]! : "127.0.0.1";
  const started = performance.now();
  const child = fork(entry, ["--adapter", adapter, ...args], {
    execArgv, stdio: ["ignore", "pipe", "pipe", "ipc"], env: { ...process.env, NODE_ENV: "production" },
  });
  let stderr = "";
  child.stderr!.on("data", (data) => void (stderr += data));
  const port = await new Promise<number>((resolve, reject) => {
    child.once("exit", (code) => reject(new Error(`${adapter} exited ${code}\n${stderr}`)));
    child.stdout!.on("data", (data) => {
      const line = data.toString().split("\n").find((text: string) => text.startsWith('{"ready"'));
      if (line) resolve(JSON.parse(line).port);
    });
  });
  return {
    port, origin: `http://${host}:${port}`, startupMs: performance.now() - started, child,
    stop: () => new Promise((resolve) => {
      child.once("exit", () => resolve());
      child.kill("SIGKILL");
    }),
  };
}
