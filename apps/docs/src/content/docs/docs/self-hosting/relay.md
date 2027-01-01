---
title: Run a relay
description: Run a relay that also serves a web app, use it without web pages, and what to do if your pages are hosted elsewhere.
---

`connkit serve` runs a relay and a web server for a folder of static files in one process, on one port. Browsers get your web app from it. Apps and programs without web pages [connect to the relay alone](#use-it-without-web-pages). Use it while you develop, and for an event on a local network. It needs no internet access.

It is not for the public internet. Nothing limits how many rooms or seats one address may take, see [Limits](/docs/self-hosting/limits/#do-not-expose-it-to-the-internet).

## Get the command

ConnKit is not on npm yet. Clone the repository as in the [Quickstart](/docs/quickstart/), then build it:

```sh
pnpm install --frozen-lockfile
pnpm build
```

The command is then `node apps/local/dist/cli.js`. These pages write `connkit` for it. It needs Node.js 24 or later.

## Serve a web app

Build your app to static files with this layout:

```text
dist/
  index.html          the host page, at /
  join/
    index.html        the page for participants, at /join/
  app.js, style.css   anything else
```

Then pass the folder:

```sh
node apps/local/dist/cli.js serve /path/to/your-app/dist --lan
```

```text
Host page   http://localhost:4000/
Player page http://192.168.1.5:4000/join/
…
Open to every device on this network, without encryption. Use a network you trust.
Rooms are kept in memory and end with this process.
```

Open the host page on the laptop and the player page on the others. Leave out `--lan` to accept connections from this computer only. All options are in [Command line](/docs/self-hosting/cli/).

The layout is a convention, not a rule. The relay does not care which page is the host. Only the printed player address and its QR code need `join/index.html`. Several apps can share one relay: put each into a folder of its own and give each its own `appId`.

In your pages, leave out `endpoint`. The default is the origin that served the page, which is the relay.

### How files are served

- A folder address needs its trailing slash. Without it, the relay redirects and keeps the query, so links with `?code=` work.
- There is no fallback to `index.html` for unknown paths, so a client-side router needs hash addresses. An unknown path is a 404.
- Files and folders whose name starts with a dot are not served, and symbolic links that lead out of the folder are not followed.
- Files are read with each request. After a new build, reload the page. You do not have to restart the relay.
- Responses are not compressed, and range requests are not supported.
- Addresses below `/v1/` belong to the [protocol](/docs/protocol/http/). A file there is never served.

## Use it without web pages

Programs such as a [Node.js client](/docs/reference/client/#in-nodejs), or anything else that speaks the [protocol](/docs/protocol/overview/), need only the relay. The command still requires a folder that exists. It may be empty:

```sh
mkdir -p empty
node apps/local/dist/cli.js serve empty --lan
```

- Set `endpoint` in each program to the relay's address, such as `http://192.168.1.5:4000`.
- The command still prints a `Host page` address, where an empty folder gives a 404. The relay works all the same.
- Without `join/index.html` it prints neither a player address nor the network address it chose. Look up the computer's address in its network settings.
- Do not use a folder with other files, such as your source code. Everything in it is served, except for names that start with a dot.

You can mix both: serve a dashboard as a web page, and let sensors join its room from Node.js.

## Pages from another origin

This section is about browsers only.


A web page can use this relay only if it has the same origin: the same scheme, host and port. With `endpoint` set to a `connkit serve` on another origin, every call fails with `UNREACHABLE`. The port counts, so this includes a development server on the same laptop.

| Request | What the relay does |
| --- | --- |
| `POST /v1/…` that opens, joins or resumes | Accepts JSON only, so a browser first asks for permission with an `OPTIONS` request. The relay answers 405 and never sends an `Access-Control-Allow-Origin` header, so the browser stops there. |
| WebSocket | Does not check the origin. But a connection needs a ticket, which only the request above gives out. |

There is no option to allow other origins. You have these choices:

- **Serve the pages from the relay**, as above. This is the normal way.
- **Put a proxy in front** that serves your pages and forwards `/v1/`, including WebSockets, to the relay. To the browser it is one origin, and you still leave out `endpoint`.
- **Use a program instead of a web page.** Only browsers enforce the rule. A Node.js program can set `endpoint` to any relay that it can reach.

For example, with Vite's development server:

```js
// vite.config.js
export default {
  server: { proxy: { "/v1": { target: "http://localhost:4000", ws: true } } },
};
```

Start the relay without `--lan` for this. With `--lan`, `room.joinUrl()` replaces the origin with the relay's network address, where your development server's pages are not.

A page served over `https` also cannot connect to an `http` relay. See [HTTPS](/docs/self-hosting/https/).

The [managed service](/docs/managed-service/) is for web pages hosted elsewhere.

## Phones cannot connect

1. Start the relay with `--lan`. Without it only this computer can connect.
2. Use the printed network address on the phone. `localhost` leads back to the phone itself.
3. If the laptop has several addresses, choose one with `--address`.
4. Check that the firewall allows the port. Guest Wi-Fi can keep devices apart. Try a hotspot.

[Local network](/docs/self-hosting/local-network/#when-devices-cannot-connect) has a table of symptoms.

## Next steps

- [Prepare an event](/docs/self-hosting/local-network/) on a local network.
- [Keep rooms through a restart](/docs/self-hosting/restarts/) with `--data`.
- [Encrypt the connection](/docs/self-hosting/https/).
