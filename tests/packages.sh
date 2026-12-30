#!/usr/bin/env bash
# Installs the packed public packages in an empty folder and runs them, as a user of a release would.
set -euo pipefail
cd "$(dirname "$0")/.."
work=$(mktemp -d)
trap '[ -z "${pid:-}" ] || { kill "$pid"; wait "$pid" || true; }; rm -rf "$work"' EXIT

for package in packages/protocol packages/sdk packages/react apps/local; do
  (cd "$package" && pnpm pack --pack-destination "$work" >/dev/null)
done
cd "$work"
if grep -l '"@connkit/core"' <(tar -xOzf connkit-server-*.tgz package/dist); then
  echo "the server package imports the private core" >&2; exit 1
fi
cat > package.json <<JSON
{ "private": true, "type": "module",
  "dependencies": { "@connkit/protocol": "file:$(echo connkit-protocol-*.tgz)", "@connkit/sdk": "file:$(echo connkit-sdk-*.tgz)", "@connkit/react": "file:$(echo connkit-react-*.tgz)", "react": "^19", "@connkit/server": "file:$(echo connkit-server-*.tgz)" },
  "overrides": { "@connkit/protocol": "\$@connkit/protocol", "@connkit/sdk": "\$@connkit/sdk" } }
JSON
npm install --omit=dev --no-audit --no-fund --loglevel=error
mkdir public && echo host > public/index.html
# Not through npx, which would leave the relay running when it is killed.
./node_modules/.bin/connkit serve public --port 0 --data rooms.db > out & pid=$!
for _ in $(seq 50); do grep -q 'Only this' out && break; sleep 0.1; done
origin=$(grep -o 'http://localhost:[0-9]*' out | head -1)
cat > play.mjs <<'JS'
import { createClient } from "@connkit/sdk";
import { Connection } from "@connkit/react";
const app = createClient({ appId: "packed", endpoint: process.argv[2] });
const connection = new Connection();
await connection.open(() => app.host());
const { room } = connection.state;
if (room.durability !== "disk") process.exit(1);
room.on("hi", (player, data) => player.send("hello", data));
const player = await app.join(room.code);
player.on("hello", (data) => { console.log(`packed packages work: ${data}`); room.close(); process.exit(0); });
player.send("hi", "ok");
setTimeout(() => process.exit(1), 5000);
JS
node play.mjs "$origin"
