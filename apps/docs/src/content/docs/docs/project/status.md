---
title: Project status
description: What works in ConnKit today, how it was tested, and what nobody has tried yet.
---

**Everything in ConnKit is a beta right now:** the SDK, the React bindings, the relay with the `connkit` command, the protocol and the managed service. Anything can still change, also in ways that need a change in your app, and there is no promise of availability or support.

Phone testing has covered a few recovery checks with Chrome on one iPhone. Android and load testing are still open.

## At a glance

| Part | State |
| --- | --- |
| SDK and React bindings | Work, in TypeScript, for browsers. The SDK also runs in Node.js 24 or later. Not on npm, so you use them from the [repository](https://github.com/ConnKit/connkit). |
| Apps on other platforms | Possible through the [open protocol](/docs/protocol/write-a-client/). Bindings are [planned](/docs/project/roadmap/). |
| Relay, the `connkit` command | Works, with rooms in memory or in a file. Not on npm either. |
| Protocol version 1 | Written down and covered by [fixtures](/docs/protocol/overview/#fixtures). Not frozen before the first release. |
| Managed service | [Private beta](/docs/managed-service/), free and by invitation. |
| [Licence](/docs/project/licence/) | Apache-2.0 for the SDK, the React bindings and the protocol. AGPL-3.0 for the relay. |

## What works

- Rooms with a code, private messages, broadcasts and groups.
- Participants and hosts that come back after lost connections and sleep, and in a browser after reloads, with the same identity.
- Public state for everyone, and checkpoints for the host.
- Taking over a room on a second device, planned or after a failure.
- Polls and written answers that the relay collects.
- A clock that all devices share, and estimates of when an input was sent.
- Rooms that outlive a restart of the relay.
- Use without an internet connection, on a local network.

## How it was tested

- **Automated tests** cover the protocol, the relay, both kinds of storage and the SDK.
- **Simulated networks** run the real SDK and relay with unequal delays, jitter, stalls, lost connections and clocks that drift.
- **Headless desktop Chromium** plays the examples from start to end, including reloads, lost connections and a change of host.
- **Node.js** runs a host and a participant with the packed SDK, without a browser.
- **Python** checks the fixtures with a separate validator, so that the protocol does not depend on one implementation.

Every result has its conditions and limits in [`docs/results`](https://github.com/ConnKit/connkit/tree/main/docs/results).

In nine managed service staging runs with three to five rooms each, every room resumed without anyone re-entering a code after a relay node failure. Room takeover took 14.7 to 17.8 s, and the longest gap in live messages was 24.5 s. Nine runs are too few to estimate the 95th percentile of recovery time.

Chrome on one iPhone reconnected as the same participant after a relay node failure, both while open and after a minute locked. Joining just after the failure passed after the SDK's join timeout was raised to 30 s. In one upgrade from the single-node version, the running room kept its iPhone participant and its open poll. See the [M5 results](https://github.com/ConnKit/connkit/blob/main/docs/results/m5.md).

## What has not been tested

| Not tested | What could differ |
| --- | --- |
| Android and the remaining iOS checks | Recovery on Android, what remains of a page that the system has discarded, and how other phones behave during an upgrade |
| Safari and Firefox | Anything that depends on the browser |
| Real Wi-Fi at a venue | Access points that separate devices, weak signals, login pages |
| Sustained load | How many devices one relay can serve. No number is claimed. |
| Time between two physical screens | Display and touch delays are not part of any measurement so far |
| Certificates on phones | HTTPS on a local network was tested without a phone |

The [real device checklist](https://github.com/ConnKit/connkit/blob/main/docs/real-device-checklist.md) has the steps for these. If you can try some on your devices, please report the result as an [issue](https://github.com/ConnKit/connkit/issues), also if all went well.

## Should you use it?

For trying out an idea, yes. For an event, rehearse with the same devices and the same network first, and keep a way to go on without it. For a product, wait for a release.

[Roadmap](/docs/project/roadmap/) shows what comes next.
