---
title: Security
description: What the relay enforces, what your app has to check, which values are secrets, and what plain HTTP and room codes do not protect.
---

ConnKit connects devices of people who were given a code. It has no accounts and does not know who anyone is. This guide says what you can rely on and what is left to you.

## Who trusts whom

- **The host decides everything in your app.** Participants have to trust it. A dishonest host can make up results.
- **Participants are not trusted.** Anyone can change a web page in the developer tools or write a client of their own, and send any message the protocol allows.
- **The relay sees everything.** It reads messages, state, checkpoints and answers in clear text. HTTPS protects the way to the relay, not the data on it. There is no end-to-end encryption.

Put rules into the host app. A check in the participant app, such as a disabled button, is a convenience for honest people.

## What the relay enforces

| The relay makes sure that | So you do not have to |
| --- | --- |
| A message comes from the participant it names | Put IDs or passwords into messages |
| Participants can send only to the host, never to each other | Filter messages between participants |
| Only the host can broadcast, set state, change groups, remove people and read checkpoints or answers | Check for these in your app |
| Private and group messages go only to the recipients you chose | Encrypt them for other participants |
| Receipt time and order of inputs are its own | Trust times from devices |
| A participant answers a poll at most once, and a collection as often as allowed | Count answers yourself |
| One participant sends at most 20 messages per second, with bursts of 40, of 16 KiB each, and 64 KiB per second in all, with bursts of 512 KiB | Protect the host from a flood by one device |
| Rooms of different app IDs never mix | Check the app in each message |

## What the relay does not do

| The relay does not | So you should |
| --- | --- |
| Look at the content of messages | [Validate](/docs/guides/validate-data/) every input |
| Know your rules, such as whose turn it is | Check each action in the host's listener |
| Restrict who may send an event, whatever group they are in | Check `player.groups`. See [groups](/docs/guides/groups/#give-devices-roles). |
| Know whether two participants are the same person | Not treat "one vote per participant" as "one vote per person" |
| Hide parts of the public state | Send [secrets as private messages](/docs/guides/groups/#keep-secrets-out-of-public-state) |

## Room codes are not passwords

Whoever has the code can join, and codes are made to be shared: they are short, shown on screens and part of the join link. A generated code has 6 characters. One that you choose can have as few as 4 and be easy to guess. The local relay does not limit how often someone can guess.

So do not treat presence in the room as permission. If only certain people may take part:

- Let newcomers wait, show them to the person at the host, and add those who are approved to a group. Accept inputs only from the group, and send private things only to it.
- Keep anything confidential out of the public state, since a newcomer gets it at once, before any approval.
- Set `maxPlayers` in `app.host()` if you know how many people come.

Knowing a code does not let anyone become the host or take somebody else's place.

## Remove a participant

`await player.kick()` disconnects someone and frees their place. Their app gets `onClose` with `KICKED`, or with `INVALID_CREDENTIAL` if it was offline and comes back later.

It is not a ban. **They can join again with the code, as someone new with a new ID.** ConnKit has nothing by which it could recognize the device. If someone keeps coming back, approve participants as above, or close the room and open a new one with another code.

## Keep these secret

| Secret | What it allows | Where it lives |
| --- | --- | --- |
| Recovery code | Becoming the host while the current one is gone, and reading the checkpoint | Shown by your app on request. Valid until a new one is made, it is revoked or the room ends. |
| Transfer code | The same, even while the host is connected | Valid once, for 5 minutes |
| Resume secret | Taking the place of this participant or host | In a browser, in the tab's `sessionStorage` under keys that start with `connkit:`. Elsewhere, in the `store` you pass. Changes with each connection. |
| Access key | Creating rooms in an application of the [managed service](/docs/managed-service/) | Entered by the person who hosts |
| The relay's `--data` file | Reading all checkpoints, state and answers | On the relay's disk, readable only by your user account |

- **Never put an access key into a page that others can load**, nor into your source code. Everything in a static page is public. Ask the person who hosts for it, and pass it to `app.host({ accessKey })`.
- Do not show recovery codes on a projected screen. See [Take over a room](/docs/guides/take-over-a-room/#get-a-recovery-code).
- Leave these values out of logs, screenshots and bug reports. A `.har` file recorded with the developer tools contains resume secrets.
- On a shared computer, pass `store: null` to `createClient` to keep nothing. `resume` and `resumeHost` then never find a room, so a reload loses the place.

Participant IDs such as `p3` are not secrets. They only name someone.

## Show participants' data as text

In an app that runs in a browser, the most likely serious mistake is to insert a name or an answer as HTML. A participant can then run code in the host's page, read its resume secret and take over the room, or reach every other participant through the public state.

```ts title="names.ts"
declare const label: HTMLElement;
declare const name: string;

label.textContent = name; // Safe
// label.innerHTML = name; // Runs code from participants
```

- Use `textContent`, or a framework that escapes text, and avoid `innerHTML`, `dangerouslySetInnerHTML` and `v-html`.
- Check that an address starts with `https:` before you use it in a link or an image.
- A [Content Security Policy](https://developer.mozilla.org/en-US/docs/Web/HTTP/Guides/CSP) without `unsafe-inline` limits the damage of a mistake. `connkit serve` does not set one, but a `<meta http-equiv="Content-Security-Policy">` tag in your page works. Allow connections to the relay in `connect-src`.

Apps on the same origin share storage and can read each other's pages. Do not serve your app from an origin where people you do not trust can publish pages.

## On a local network without HTTPS

`connkit serve --lan` uses plain HTTP unless you give it a certificate. Everyone on the same network may then be able to read all messages and the resume secrets, and with the host's secret run the room. Someone who can change the traffic can also replace your page.

That can be fine for a game among friends on your own router. For anything else, [set up HTTPS](/docs/self-hosting/https/). Encryption keeps outsiders out. It does not limit those who have the room code.

## Do not put the local relay on the internet

`connkit serve` is made for one computer or a network you trust. Nothing in it limits how many rooms or seats one address may take, so a single person could fill it up. It has no accounts and no limit on guessing codes, and its limits have not been load tested. Do not forward a port to it, and do not run it on a public server.

For devices on different networks, see the [managed service](/docs/managed-service/).

A page from another website cannot open or join rooms on a local relay through someone's browser, since the relay does not allow requests from other origins. That does not replace a firewall, because programs other than browsers are not bound by it.

## Checklist

1. Each input event has a validator, and its listener checks whether this participant may do that now.
2. No input is inserted as HTML, on any page.
3. The public state has nothing that one participant must not know.
4. Recovery codes are shown only on request and away from the projector.
5. No access key is in the source or the built files.
6. The network is trusted, or HTTPS is on.

## Next steps

- [Validate data](/docs/guides/validate-data/) has the code for the first two points.
- [Identity](/docs/concepts/identity/) explains tickets and resume secrets.
- [Limits](/docs/self-hosting/limits/) lists what the local relay refuses.
