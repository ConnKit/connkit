import { connect, createServer, type AddressInfo, type Socket } from "node:net";

/**
 * TCP proxy that imitates losing Wi-Fi. A cut discards bytes in both directions without FIN or RST and
 * leaves new connections unanswered. After restore only new connections work, as when a phone returns
 * with another address.
 */
export async function wifiProxy(targetPort: number, host = "127.0.0.1", port = 0) {
  let down = false;
  const links = new Set<{ client: Socket; upstream: Socket; dead: boolean }>();
  /** First line of every request, which is where URL credentials show up. */
  const requestLines: string[] = [];

  const server = createServer((client) => {
    const upstream = connect(targetPort, host);
    const link = { client, upstream, dead: down };
    links.add(link);
    let first = true;
    client.on("data", (data) => {
      if (first) requestLines.push(data.toString("latin1").split("\r\n", 1)[0]!);
      first = false;
      if (!link.dead) upstream.write(data);
    });
    upstream.on("data", (data) => void (link.dead || client.write(data)));
    client.on("close", () => void (link.dead || upstream.destroy()));
    upstream.on("close", () => void (link.dead || client.destroy()));
    client.on("error", () => {});
    upstream.on("error", () => {});
  });
  await new Promise<void>((resolve) => server.listen(port, host, resolve));
  return {
    port: (server.address() as AddressInfo).port,
    requestLines,
    cut() {
      down = true;
      for (const link of links) link.dead = true;
    },
    /** Closes every link, which both ends notice, and refuses new ones until restore. */
    sever() {
      down = true;
      for (const { client, upstream } of links) {
        client.destroy();
        upstream.destroy();
      }
    },
    restore() {
      down = false;
    },
    close() {
      for (const { client, upstream } of links) {
        client.destroy();
        upstream.destroy();
      }
      server.close();
    },
  };
}
