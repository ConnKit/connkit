---
title: Roadmap
description: What is done, what is being built and what is planned for ConnKit.
---

This is the order in which ConnKit is being built. Plans can change, and there are no dates. Nothing under "Planned" exists yet, so do not build on it.

| Milestone | What you get | State |
| --- | --- | --- |
| M0 | The decision for plain WebSockets and JSON | Done |
| M1 | Rooms, codes, messages and a relay on your laptop | Done |
| M2 | Reconnection, presence and a shared clock | Done |
| M3 | A second host, saved state, groups, polls, React | Done |
| M4 | The managed service, in private beta | Done |
| M5 | Rooms that continue when a relay process is lost | Done |
| M6 | Free beta of the managed service, by invitation | In progress |
| M7 | Rooms for audiences of thousands | Planned |
| M8 | Binary data, HTTP polling and raw TCP | Planned |
| M9 | The managed service for everyone, with paid plans | Planned |

"Done" means built and tested in simulation and desktop Chromium. Several steps on [real devices](/docs/project/status/#what-has-not-been-tested) are still open for M1 to M5.

## Done last

**M5: rooms that outlive a relay process.** Where several relay processes share a store, another one can continue the rooms of one that fails or is updated. That has been tried in the staging environment of the managed service, and the `connkit` command does not do it. Participants and hosts stay in the same room and enter no code again. The SDK does its part:

- Every refusal says whether trying again can help, in `retryable`.
- `join` waits up to 30 seconds for a relay that restarts, without taking two seats.
- A room can end or be left while the relay restarts, and the SDK repeats the request until it is confirmed.

Every room resumed in nine managed service staging runs covering three kinds of relay node failure. The results also cover version changes and three recovery checks with Chrome on one iPhone. See the [M5 results](https://github.com/ConnKit/connkit/blob/main/docs/results/m5.md).

## Planned

**M6: a free beta by invitation.** Invited people sign in with GitHub or Google and set up their own applications. The beta costs nothing and has limits, which will be published together with terms and a privacy policy. You can delete your account and everything that belongs to it.

**M7: large audiences.** The goal is a vote with 5,000 people in one room. This needs:

- A mode in which participants only answer questions and send no other messages.
- Presence as a total for the host, instead of one event for every person.
- Measurements, and published limits that follow from them.

**M8: more ways to connect.** WebSockets with JSON stay the default, and existing apps keep working. Added to them are:

- Binary frames, so that an app can send bytes without turning them into text first.
- HTTP polling, as a fallback for networks that block WebSockets. It will be slower, and the shared clock less exact.
- Raw TCP, for devices and programs without a WebSocket library.

**M9: the managed service for everyone.** This comes last, once the rest is complete: open sign-up, and paid plans with hard limits. Going over a limit will never cost extra.

**Bindings for platforms other than the web.** Today there is one SDK, for browsers and Node.js. Apps on other platforms can take part already by [speaking the protocol](/docs/protocol/write-a-client/), but have to handle reconnection and time themselves.

**Smaller things**, not tied to a milestone:

- Packages on npm: `@connkit/sdk`, `@connkit/react`, `@connkit/protocol` and `@connkit/server`, which has the `connkit` command.
- Tests on Android and more iPhones, in real venues. So far, one iPhone has gone through [a few recovery checks](/docs/project/status/).
- Load tests with many rooms and participants at once.

## Under consideration

- **One web page to join any application.** Codes are only unique within an application, so this needs a way to choose it.

## Not planned

ConnKit will not do these. Use something else for them, possibly next to it:

- Physics and fast action that is simulated on every device in step.
- Voice and video.
- Choosing a new host among the participants by itself. Taking over needs a code, so that a stranger cannot become the host.
- Game logic on the relay. It runs on the host.

The [implementation plan](https://github.com/ConnKit/connkit/blob/main/docs/implementation-plan.md) has the criteria for each milestone. To ask for something, open an [issue](https://github.com/ConnKit/connkit/issues).
