---
title: HTTPS
description: Encrypt the connection to a relay on your own network, with a certificate for a real domain or one you make yourself.
---

Without encryption, anyone on the network can read messages and the secrets that identify a participant or host. Someone who captures a host's secret can run the room. That may be fine for a game among friends on your own router. Otherwise use a certificate.

Web pages opened over plain HTTP from another computer also lack some browser features, such as `crypto.randomUUID`, the clipboard and wake lock. The SDK does not need them, but your app may.

`--cert` and `--key` turn on HTTPS for the files and encrypted WebSockets for the relay, on the same port. The relay does not serve plain HTTP beside it, and does not redirect from it. Web pages served by the relay need no change. Programs need an `https` address as their `endpoint`, and have to trust the certificate. For one you make yourself, start Node.js with the environment variable `NODE_EXTRA_CA_CERTS` set to the root certificate.

Choose a certificate:

| | For a real domain | Made by yourself |
| --- | --- | --- |
| Phones need preparation | No | Each must install your root certificate |
| You need | A domain name, and internet access to get the certificate | The `mkcert` tool |
| Suits | An audience | A few devices you own |

`connkit` below stands for the command from [Run a relay](/docs/self-hosting/relay/#get-the-command).

## Use a certificate for a real domain

1. Get a certificate for a name you own, for example `play.example.org`, with a DNS challenge. The laptop does not have to be reachable from the internet.
2. Make that name lead to the laptop's local address, in the router's DNS or in public DNS. Some routers drop public DNS answers with local addresses (*rebind protection*). Allow the name there.
3. Start the relay with the full chain and the name:

   ```sh
   connkit serve dist --lan --address play.example.org --cert fullchain.pem --key privkey.pem
   ```

4. Open `https://play.example.org:4000/` on the laptop and the printed player address on a phone.

If the event has no internet access, the name has to be in the router's DNS, since phones cannot ask a public server.

## Make a certificate yourself

1. With [mkcert](https://github.com/FiloSottile/mkcert), create a root that this laptop trusts, and a certificate for the laptop's address:

   ```sh
   mkcert -install
   mkcert 192.168.1.5 localhost
   ```

2. Start the relay with the two files that it wrote:

   ```sh
   connkit serve dist --lan --address 192.168.1.5 --cert 192.168.1.5+1.pem --key 192.168.1.5+1-key.pem
   ```

3. Install the root certificate on every phone. `mkcert -CAROOT` prints the folder with `rootCA.pem`. On iOS, also enable it under Settings → General → About → Certificate Trust Settings.

:::caution
Never copy the root's private key, `rootCA-key.pem`, anywhere. Whoever has it can impersonate any site to those phones.
:::

## The command's own address

The command always prints an address at `localhost` as the host page, such as `https://localhost:4000/`. A certificate for a real domain does not cover `localhost`, so open the host page at the name instead. `room.joinUrl()` uses the address from `--address`, so links and QR codes on your host page fit the certificate.

## Renew

The relay reads the certificate when it starts, so restart it after a renewal. With [`--data`](/docs/self-hosting/restarts/) the rooms continue.

## If it does not work

| What you see | Likely cause | What to do |
| --- | --- | --- |
| "Not private" or "not trusted" | The phone does not trust the issuer | Install the root, or use a certificate for a real domain |
| A name mismatch | The address in the link is not in the certificate | Start with `--address` set to a name or address that is |
| It works on a laptop, not on phones | The intermediate certificate is missing | Pass the full chain, not only the certificate |
| "Expired" or "not yet valid" | The certificate, or the clock of a device that has been offline | Renew it, or set the clock |
| The page loads and then cannot connect | The browser accepted the page after a warning but not the WebSocket | Fix the certificate. Skipping the warning is not enough in every browser. |
| The page does not load at all | The link starts with `http` | Open the `https` address |
| The command says `Cannot read …` | The path or the file's permissions | Check both. Keys from a certificate tool are often readable by the administrator only. |

An app with an `https` endpoint never falls back to an unencrypted connection. The SDK refuses a relay address that is not encrypted, and browsers do too.

## Next steps

- [Security](/docs/guides/security/) covers what encryption does not: who may join and what they may send.
- [Restarts](/docs/self-hosting/restarts/) explains what continues after a renewal.
