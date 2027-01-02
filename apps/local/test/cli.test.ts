import assert from "node:assert/strict";
import { execFile, execFileSync, spawn } from "node:child_process";
import { readFileSync } from "node:fs";
import { request } from "node:https";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { WebSocket } from "ws";
import { lanAddresses } from "../src/lan.ts";

const cli = join(import.meta.dirname, "../dist/cli.js");
const run = (...args: string[]) => new Promise<{ code: number; out: string; err: string }>((resolve) =>
  execFile(process.execPath, [cli, ...args], (error, out, err) => resolve({ code: Number(error?.code ?? 0), out, err })));

async function start(...args: string[]) {
  const child = spawn(process.execPath, [cli, "serve", ...args, "--port", "0"]);
  let out = "";
  await new Promise<void>((resolve, reject) => {
    child.stdout.on("data", (data) => {
      out += data;
      if (/Only this|Open to/.test(out)) resolve();
    });
    child.stderr.on("data", (data) => reject(new Error(String(data))));
  });
  const stop = () => new Promise<number | null>((resolve) => {
    child.once("exit", resolve);
    child.kill("SIGINT");
  });
  return { out, stop, port: Number(/localhost:(\d+)/.exec(out)![1]) };
}

const openssl = (() => {
  try {
    execFileSync("openssl", ["version"]);
    return true;
  } catch {
    return false;
  }
})();

test("bad arguments explain themselves and exit 1", async () => {
  assert.equal((await run("--help")).code, 0);
  for (const [args, message] of [
    [[], /Expected: connkit serve/], [["serve"], /Expected/], [["serve", "/nonexistent-folder"], /Not a folder/],
    [["serve", ".", "--port", "99999"], /Not a port/], [["serve", ".", "--address", "10.0.0.1"], /--lan/],
    [["serve", ".", "--lan", "--address", "no/pe"], /Not an IPv4/], [["serve", ".", "--cert", "x"], /belong together/],
    [["serve", ".", "--cert", "/none", "--key", "/none"], /Cannot read/], [["serve", ".", "--data", "/nonexistent-folder/x.db"], /Cannot keep rooms/], [["serve", ".", "--bogus"], /--bogus/],
    [["serve", ".", "--limit", "rooms"], /<name>=<value>/], [["serve", ".", "--limit", "rooms=0"], /rooms=0: expected a whole number from 1 to 1000000/],
  ] as const) {
    const { code, err } = await run(...args);
    assert.equal(code, 1);
    assert.match(err, message);
    assert.doesNotMatch(err, /\n\s+at /);
  }
});

test("serves locally by default, to the network only with --lan, and stops on SIGINT", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "connkit-cli-"));
  t.after(() => rm(dir, { recursive: true }));
  await mkdir(join(dir, "join"));
  await writeFile(join(dir, "index.html"), "host");
  await writeFile(join(dir, "join/index.html"), "player");
  const elsewhere = "127.0.0.2"; // Loopback too, but not the address bound by default.

  const local = await start(dir);
  assert.match(local.out, /Player page http:\/\/localhost:\d+\/join\/\nOnly this computer/);
  assert.equal(await (await fetch(`http://127.0.0.1:${local.port}/`)).text(), "host");
  if (process.platform === "linux") await assert.rejects(fetch(`http://${elsewhere}:${local.port}/`));
  assert.equal(await local.stop(), 0);

  const lan = await start(dir, "--lan", "--address", "10.1.2.3");
  assert.match(lan.out, new RegExp(`Player page http://10\\.1\\.2\\.3:${lan.port}/join/`));
  assert.match(lan.out, /█/);
  const created = await fetch(`http://127.0.0.1:${lan.port}/v1/apps/quiz/rooms`, { method: "POST", headers: { "content-type": "application/json" }, body: "{}" });
  assert.equal((await created.json() as any).joinOrigin, `http://10.1.2.3:${lan.port}`);
  if (process.platform === "linux") assert.equal((await fetch(`http://${elsewhere}:${lan.port}/join/`)).status, 200);
  assert.equal(await lan.stop(), 0);
});

test("a limit given on the command line holds", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "connkit-limit-"));
  t.after(() => rm(dir, { recursive: true }));
  const served = await start(dir, "--limit", "rooms=1", "--limit", "connections=50", "--limit", "sockets=40");
  t.after(served.stop); // Also if something below fails.
  const create = async () => (await fetch(`http://127.0.0.1:${served.port}/v1/apps/quiz/rooms`, { method: "POST", headers: { "content-type": "application/json" }, body: "{}" })).json() as any;
  assert.ok((await create()).ticket);
  assert.equal((await create()).code, "FULL");
});

test("with a certificate everything goes over HTTPS and WSS", { skip: !openssl && "needs openssl" }, async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "connkit-tls-"));
  t.after(() => rm(dir, { recursive: true }));
  await mkdir(join(dir, "public/join"), { recursive: true });
  await writeFile(join(dir, "public/index.html"), "host");
  await writeFile(join(dir, "public/join/index.html"), "player");
  const [cert, key] = [join(dir, "cert.pem"), join(dir, "key.pem")];
  execFileSync("openssl", ["req", "-x509", "-newkey", "ec", "-pkeyopt", "ec_paramgen_curve:prime256v1", "-nodes", "-days", "1", "-subj", "/CN=quiz.test",
    "-addext", "subjectAltName=DNS:localhost,DNS:quiz.test", "-keyout", key, "-out", cert], { stdio: "ignore" });
  const served = await start(join(dir, "public"), "--lan", "--address", "quiz.test", "--cert", cert, "--key", key);
  assert.match(served.out, new RegExp(`Host page   https://localhost:\\d+/\\nPlayer page https://quiz\\.test:${served.port}/join/`));
  assert.doesNotMatch(served.out, /without encryption/);
  const ca = readFileSync(cert);
  const body = await new Promise<any>((resolve, reject) => {
    request({ host: "localhost", port: served.port, path: "/v1/apps/quiz/rooms", method: "POST", ca, headers: { "content-type": "application/json" } }, async (response) => {
      resolve(JSON.parse(Buffer.concat(await response.toArray()).toString()));
    }).on("error", reject).end("{}");
  });
  assert.equal(body.joinOrigin, `https://quiz.test:${served.port}`);
  const socket = new WebSocket(`wss://localhost:${served.port}${body.relayUrl}`, { ca });
  socket.on("open", () => socket.send(JSON.stringify({ v: 1, op: "hello", ticket: body.ticket })));
  const [welcome] = await new Promise<any[]>((resolve, reject) => {
    socket.on("error", reject);
    socket.on("message", (data) => resolve([JSON.parse(String(data))]));
  });
  assert.deepEqual([welcome.op, welcome.durability], ["welcome", "memory"]);
  await assert.rejects(fetch(`http://localhost:${served.port}/`));
  socket.close();
  assert.equal(await served.stop(), 0);
});

test("LAN addresses put real networks before containers and VPNs", () => {
  const entry = (address: string, internal = false) => ({ address, internal, family: "IPv4", netmask: "", mac: "", cidr: null }) as const;
  assert.deepEqual(lanAddresses({
    lo: [entry("127.0.0.1", true)], docker0: [entry("172.17.0.1")], tailscale0: [entry("100.64.0.1")],
    eth0: [entry("203.0.113.5"), { ...entry("fe80::1"), family: "IPv6", scopeid: 0 }], wlan0: [entry("192.168.1.5"), entry("169.254.1.1")],
  }), ["192.168.1.5", "203.0.113.5", "172.17.0.1", "100.64.0.1"]);
});
