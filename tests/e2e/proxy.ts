import { connect, createServer, type AddressInfo, type Socket } from "node:net";

/** A TCP hop that can be slow, unequal in its two directions, or gone. */
export async function proxy(targetPort: number, delay: { up: number; down: number } = { up: 0, down: 0 }) {
  let down = false;
  const links = new Set<{ client: Socket; upstream: Socket; dead: boolean }>();
  const server = createServer((client) => {
    const upstream = connect(targetPort, "127.0.0.1");
    client.setNoDelay();
    upstream.setNoDelay();
    const link = { client, upstream, dead: down };
    links.add(link);
    // Equal timeouts run in the order they were set, so bytes stay in order.
    const carry = (to: Socket, ms: number) => (data: Buffer) => void setTimeout(() => link.dead || to.write(data), ms);
    client.on("data", carry(upstream, delay.up));
    upstream.on("data", carry(client, delay.down));
    client.on("close", () => void setTimeout(() => link.dead || upstream.destroy(), delay.up));
    upstream.on("close", () => void setTimeout(() => link.dead || client.destroy(), delay.down));
    client.on("error", () => {});
    upstream.on("error", () => {});
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const destroy = () => {
    for (const { client, upstream } of links) {
      client.destroy();
      upstream.destroy();
    }
    links.clear();
  };
  return {
    origin: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    /** Loses everything in silence. New connections open but get no answer. */
    cut() {
      down = true;
      for (const link of links) link.dead = true;
    },
    /** Only new connections work, as when a phone comes back with another address. */
    restore: () => void (down = false),
    /** Closes every connection, which both ends notice. */
    sever: destroy,
    close() {
      destroy();
      server.close();
    },
  };
}
