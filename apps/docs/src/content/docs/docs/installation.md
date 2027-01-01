---
title: Installation
description: Add ConnKit to your own web app or Node.js program while it is not on npm, and run it with a relay.
---

This page sets up a project of your own, outside the ConnKit repository. You end with a web app of two pages that exchange a message, and a build that the [tutorials](/docs/tutorials/remote-control/) continue from. For a program without web pages, [install the packages](#build-the-packages) and go on with [Node.js](#use-it-in-nodejs). To only see ConnKit work, run the [quickstart](/docs/quickstart/) instead.

:::caution[Not on npm yet]
`npm install @connkit/sdk` does not work yet. Until the first release you build the packages from source and install the archives. Names and limits can still change, so keep the archives with your project.
:::

## What you need

- [Node.js](https://nodejs.org/) 24 or later
- [pnpm](https://pnpm.io/installation) 12 and Git, to build ConnKit. Your own project can use npm.

| Package | What it is | Where it runs |
| --- | --- | --- |
| `@connkit/sdk` | The client for host and participants | In your app |
| `@connkit/protocol` | The message format, which the SDK depends on | In your app |
| `@connkit/server` | The `connkit` command: a relay that can also serve web pages | On your computer |
| `@connkit/react` | Optional [React hooks](/docs/guides/react/) | In your bundle |

## Build the packages

Create a folder for your project, then pack ConnKit into it. Replace `~/my-app` with the absolute path of your folder.

```sh
mkdir -p ~/my-app/vendor

git clone https://github.com/ConnKit/connkit.git
cd connkit
pnpm install --frozen-lockfile
pnpm build

for package in packages/protocol packages/sdk packages/react apps/local; do
  (cd "$package" && pnpm pack --pack-destination ~/my-app/vendor)
done
```

`vendor` now holds four `.tgz` files. To get a newer version later, run `git pull` and then everything from `pnpm install` again.

## Install them

```sh
cd ~/my-app
npm init -y
npm pkg set type=module
npm install ./vendor/connkit-protocol-0.0.0.tgz ./vendor/connkit-sdk-0.0.0.tgz
npm install --save-dev ./vendor/connkit-server-0.0.0.tgz esbuild typescript
```

Install the protocol and the SDK in the same command. The SDK asks for `@connkit/protocol`, and npm would look for it in the registry and fail with a 404.

Every build has the version `0.0.0`. After you replace an archive with a newer one, run the same `npm install` commands again. If the old code is still there, delete `node_modules` and `package-lock.json` first.

<details>
<summary>With pnpm instead of npm</summary>

pnpm needs to be told where the SDK finds the protocol package. Create `pnpm-workspace.yaml` in your project:

```yaml title="pnpm-workspace.yaml"
overrides:
  "@connkit/protocol": file:vendor/connkit-protocol-0.0.0.tgz
```

Then run `pnpm add ./vendor/connkit-sdk-0.0.0.tgz` and `pnpm add -D ./vendor/connkit-server-0.0.0.tgz esbuild typescript`.

</details>

## Lay out the folder

This web app has two static pages, one for the host and one for participants. `connkit serve` serves any folder. If it has a `join/index.html`, the command also prints the address and the QR code for participants.

```text
my-app/
├── package.json
├── vendor/               The ConnKit archives
├── src/
│   ├── shared.ts         Event types and the client, used by both pages
│   ├── host.ts
│   └── join.ts
└── public/               What is served
    ├── index.html        Host page
    ├── host.js           Built
    ├── join.js           Built
    └── join/
        └── index.html    Participant page
```

Create the two pages:

```html title="public/index.html"
<!doctype html>
<html lang="en">
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>Host</title>
  <p id="status" role="status">Opening a room…</p>
  <p><a id="link" target="_blank"></a></p>
  <script type="module" src="host.js"></script>
</html>
```

```html title="public/join/index.html"
<!doctype html>
<html lang="en">
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>Join</title>
  <p id="status" role="status">Joining…</p>
  <button id="hello">Say hello</button>
  <script type="module" src="../join.js"></script>
</html>
```

And the code:

```ts title="src/shared.ts"
import { createClient } from "@connkit/sdk";

interface Hello {
  input: { hello: string }; // Participants to host
  output: { welcome: string }; // Host to participants
}

export const app = createClient<Hello>({ appId: "hello" });
```

```ts title="src/host.ts"
import { app } from "./shared";

const status = document.querySelector("#status")!;
const link = document.querySelector<HTMLAnchorElement>("#link")!;

const room = await app.host();
status.textContent = `Room ${room.code}`;
link.href = link.textContent = room.joinUrl("join/");

room.on("hello", (player, text) => {
  status.textContent = `${player.id} says ${text}`;
  player.send("welcome", "Hello from the host");
});
```

```ts title="src/join.ts"
import { app } from "./shared";

const status = document.querySelector("#status")!;
const code = new URLSearchParams(location.search).get("code") ?? "";

const me = await app.join(code);
status.textContent = "Joined";
me.on("welcome", (text) => void (status.textContent = text));
document.querySelector<HTMLButtonElement>("#hello")!.onclick = () => void me.send("hello", "hi");
```

## Build and serve

```sh
npm pkg set scripts.build="esbuild src/host.ts src/join.ts --bundle --format=esm --outdir=public"
npm pkg set scripts.start="npm run build && connkit serve public"
npm start
```

Open `http://localhost:4000/`, follow the link on the page and press **Say hello**. Both pages show the other's message.

To join from a phone, run `npm start -- --lan` and open the link that the host page then shows. See [Use a local network](/docs/self-hosting/local-network/) if the phone cannot connect, and [the connkit command](/docs/self-hosting/cli/) for the other options.

`--format=esm` matters. These files use `await` at the top level, which only works in modules. That is also why the pages load them with `type="module"`.

## TypeScript

esbuild removes types without checking them. Add a `tsconfig.json` and run `npx tsc` to check:

```json title="tsconfig.json"
{
  "compilerOptions": {
    "target": "ES2022",
    "module": "ESNext",
    "moduleResolution": "bundler",
    "lib": ["ES2022", "DOM", "DOM.Iterable"],
    "types": [],
    "strict": true,
    "noEmit": true
  },
  "include": ["src"]
}
```

The SDK ships its own type declarations and is an ES module only. Plain JavaScript works too: leave out the type argument of `createClient`, and events and data are not checked.

Types describe your own pages. They do not check what arrives from the network, which is the job of [validators](/docs/guides/validate-data/).

## Another bundler

Any bundler that reads packages from `node_modules` works, as long as its output has the same two pages. What changes is how you develop, because a development server has an origin of its own and the relay another. The local relay does not answer pages from other origins, so let the development server pass on everything below `/v1`. With Vite, move `index.html` and `join/` from `public/` to the top of your project, load `/src/host.ts` and `/src/join.ts` in them, and delete `public/`, which Vite would copy into its output. Then add:

```js title="vite.config.js"
import { defineConfig } from "vite";

export default defineConfig({
  server: { proxy: { "/v1": { target: "http://localhost:4000", ws: true } } },
  build: {
    target: "es2022",
    rolldownOptions: { input: { host: "index.html", join: "join/index.html" } },
  },
});
```

This is the format of Vite 8. In one terminal run `npx connkit serve .` for the relay, in another `npx vite`, and open the address that Vite prints. Do not add `--lan` here, because this relay would also serve your source files to the network. For the real thing, run `npx vite build` and serve the result with `npx connkit serve dist`.

## Use another relay

In a browser, the SDK talks to the server that the page was loaded from. If the relay is somewhere else, or your app is not a web page, give its origin:

```ts title="src/other-relay.ts"
import { createClient } from "@connkit/sdk";

export const app = createClient({ appId: "hello", endpoint: "https://relay.example.com" });
```

- It is an origin with `http` or `https`. The SDK derives the WebSocket address from it.
- The relay must allow your page's origin. The local relay allows none but its own, so `endpoint` is for the [managed service](/docs/managed-service/) and for programs outside a browser, which this rule does not affect.
- A page on `https` needs a relay on `https`. Browsers block the mix.

## Use it in Node.js

The SDK runs in Node.js 24 or later without a browser or a bundler. A program can be a participant, such as a sensor that reports to a screen, or the host itself. This one takes the place of the host page from above and answers with the load of the computer:

```js title="headless.js"
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { loadavg } from "node:os";
import { createClient } from "@connkit/sdk";

// What the program needs to return to its room after a restart.
const file = "session.json";
const saved = new Map(existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : []);
const save = () => writeFileSync(file, JSON.stringify([...saved]), { mode: 0o600 });
const store = {
  getItem: (key) => saved.get(key) ?? null,
  setItem(key, value) { saved.set(key, value); save(); },
  removeItem(key) { saved.delete(key); save(); },
};

const app = createClient({ appId: "hello", endpoint: "http://localhost:4000", store });
const room = (await app.resumeHost()) ?? (await app.host());
room.on("hello", (player) => player.send("welcome", `Load: ${loadavg()[0].toFixed(2)}`));
if (room.status === "restoring") await room.ready({ restart: true });
console.log("Join at", room.joinUrl("join/"));
```

With `npm start` still running, start it in a second terminal:

```sh
node headless.js
```

Open the printed link and press **Say hello**. The page shows the load. Stop the program with Ctrl+C and start it again: it prints the same link, and the open page can go on.

Three things differ from a browser:

- **`endpoint` is required.** There is no page whose origin could be the default, and `createClient` throws without it.
- **Nothing is remembered between runs.** Browsers have `sessionStorage`. In Node.js you pass a `store`, as above, or `resume` and `resumeHost` find nothing. The file contains a secret that gives access to the room, so keep it private, and use one file per running program.
- **Nothing tells the SDK about sleep or a changed network.** It notices a dead connection when answers stop coming, and then reconnects as usual.

For other languages and platforms, [write a client](/docs/protocol/write-a-client/) for the protocol.

## Supported browsers

ConnKit has been tested in desktop Chromium only, so this table is derived from what the code uses: JavaScript modules, private class members, `Object.hasOwn`, `Array.prototype.at` and `AbortSignal.timeout`. The last is the newest of them.

| Browser | From version |
| --- | --- |
| Chrome and Edge | 103 |
| Firefox | 100 |
| Safari, also on iPhone and iPad | 16 |

WebSockets must not be blocked by a proxy or content filter. If `sessionStorage` is blocked, everything works except [returning after a reload](/docs/concepts/reconnection/). Pages served without encryption on a local network work, although browsers withhold some of their own features there, such as the clipboard and wake lock.

## Next steps

- [Build a remote control](/docs/tutorials/remote-control/) in this project.
- [How it works](/docs/concepts/architecture/) explains what the relay does and what your page does.
- [Run a relay](/docs/self-hosting/relay/) covers serving pages to other devices.
