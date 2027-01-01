# Run ConnKit on a local network

One laptop runs the relay and serves the pages. Phones and other hosts connect to it over Wi-Fi. Nothing needs the internet once it is installed.

```sh
connkit serve <folder> --lan --data rooms.db
```

In this repository, `pnpm cards --lan --data rooms.db` does the same for an example.

## Before an event

1. Use a router you control, or a phone hotspot. Connect the relay laptop by cable if you can.
2. Keep the laptop awake: plug it in and turn off sleep, also for a closed lid.
3. Start the relay and check that the printed player address opens on a phone.
4. Decide who can take over. Open the host page on a second laptop, get a recovery code from the first and write it down where players cannot see it. The example `cards` has a button for this.
5. If the relay laptop also shows the host page, losing it stops everything. Run the relay on a separate machine to be able to lose the host.

Open the host page at the network address that the relay prints, not at `localhost`, if another device may have to take over. `localhost` means a different computer on every device.

## If phones cannot connect

| What you see | Likely cause | What to do |
| --- | --- | --- |
| The page does not load on any phone | Firewall on the laptop | Allow incoming TCP connections on the port, 4000 unless changed with `--port` |
| | The address belongs to a VPN, container or other network | Compare it with the laptop's Wi-Fi address. Choose with `--address`. |
| | The access point keeps devices apart (*client* or *AP isolation*, common on guest networks) | Turn it off, or use another network or a hotspot |
| It loads on some phones only | They are on mobile data or another Wi-Fi network | Connect them to the same network, and turn off mobile data if a phone prefers it because the Wi-Fi has no internet |
| A sign-in page appears | Captive portal | Sign in on each phone first, or use another network |
| The page loads, then "Reconnecting…" repeats | A proxy or content filter blocks WebSockets | Turn it off, or encrypt the connection as below, which hides the traffic from most of them |
| Everything stops for a while | The laptop slept or changed networks | Keep it awake. If its address changed, start the relay with the new `--address`. Phones have to scan the new code. |
| A few phones drop out in a full room | Too many devices for the access point | Add access points, use 5 GHz, bring fewer devices per access point |

A phone's address bar shows whether it opened `http` or `https`. Some browsers try `https` first, so scan the code instead of typing the address.

## Encrypt the connection

Without encryption, anyone on the network can read messages and the secrets that identify a player or host. Someone who captures a host's secret can run the room. That may be fine for a game among friends on your own router. Otherwise use a certificate.

Pages opened over plain HTTP from another computer also lack some browser features, such as `crypto.randomUUID`, the clipboard and wake lock. The SDK does not need them.

**A certificate for a real domain** works on every phone without preparation. Use this for an audience.

1. Get a certificate for a name you own, for example `play.example.org`, with a DNS challenge. The laptop does not have to be reachable from the internet.
2. Make that name lead to the laptop's local address, in the router's DNS or in public DNS. Some routers drop public DNS answers with local addresses (*rebind protection*). Allow the name there.
3. Start the relay:

   ```sh
   connkit serve <folder> --lan --address play.example.org --cert fullchain.pem --key privkey.pem
   ```

**A certificate you make yourself** suits a few devices you own, because each of them must first trust it.

1. With [mkcert](https://github.com/FiloSottile/mkcert), run `mkcert -install` and then `mkcert 192.168.1.5 localhost`, with the laptop's address.
2. Start the relay with the two files as `--cert` and `--key`, and `--address 192.168.1.5`.
3. Install the root certificate on every phone. `mkcert -CAROOT` prints where it is. On iOS, also enable it under Settings → General → About → Certificate Trust Settings.

Never copy the root's private key (`rootCA-key.pem`) anywhere. Whoever has it can impersonate any site to those phones.

| What you see | Likely cause | What to do |
| --- | --- | --- |
| "Not private" or "not trusted" | The phone does not trust the issuer | Install the root, or use a certificate for a real domain |
| A name mismatch | The address in the link is not in the certificate | Start with `--address` set to a name or address that is |
| Works on a laptop, not on phones | The intermediate certificate is missing | Pass the full chain, not only the certificate |
| "Expired" or "not yet valid" | The certificate, or the clock of a device that has been offline | Renew it, or set the clock |
| The page loads and then cannot connect | The browser accepted the page after a warning but not the WebSocket | Fix the certificate. Skipping the warning is not enough in every browser. |

An `https` page never falls back to an unencrypted connection. The relay reads the certificate when it starts, so restart it after a renewal. With `--data` the rooms continue.

## Restart without losing the event

With `--data <file>`, stopping the relay keeps its rooms. Start it again within 15 minutes with the same file, port and address. Phones and hosts reconnect by themselves, which can take them up to about 10 seconds. Without `--data` a restart ends every room.

What survives is what the relay had acknowledged: checkpoints, public state, group membership, votes and answers. Messages in transit are lost, and a transfer code that was not used yet has to be issued again.

- Use a local drive. SQLite's locking does not work reliably on network shares.
- Only one relay can use a file. A second one refuses to start.
- The file contains checkpoints and answers in readable form. Only your user account can open it. A room's data is deleted when the room ends. Delete the file, and the `-wal` and `-shm` files next to it, when you no longer need any of it and the relay is stopped.
- A drive that acknowledges writes before they are safe can still lose the last ones in a power cut.

## What it is not for

Nothing limits how many rooms or seats one address may take. Do not expose the relay to the internet. The [limits](https://connkit.dev/docs/self-hosting/limits/) have not been load tested.
