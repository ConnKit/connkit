---
title: Licence
description: Which licence each part of ConnKit has, and what that means for an app, a relay of your own and a changed relay.
---

ConnKit is open source, with two licences.

| Part | Licence |
| --- | --- |
| `@connkit/sdk`, `@connkit/react`, `@connkit/protocol` | [Apache-2.0](https://github.com/ConnKit/connkit/blob/main/LICENSE) |
| Examples, this documentation and everything else in the repository, except the work of others in `.claude/skills` | Apache-2.0 |
| `@connkit/server`, which has the `connkit` command, and the packages that the relay consists of | [AGPL-3.0-only](https://github.com/ConnKit/connkit/blob/main/apps/local/LICENSE) |

This page is a summary and no legal advice. The texts of the licences are what counts.

## What you can do

| You want to | What applies |
| --- | --- |
| Build an app with the SDK, also a commercial one with closed source | Apache-2.0. Your app can have any licence. Pass on the licence text and copyright notice with the SDK. |
| Copy code from an example | The same |
| Write a client for another platform | The [protocol](/docs/protocol/overview/) is open. Your client can have any licence. |
| Run the relay as it is, also for paying customers | AGPL-3.0. Your apps are programs of their own and keep their licence, also if the relay serves their files. |
| Change the relay and let others use it over a network | AGPL-3.0. Offer these users the source code of your version, under the same licence. |
| Build a server on the relay's packages | AGPL-3.0 applies to the whole server. |

The managed service has terms of its own. They will be published before it opens to everyone.

## Contribute

Issues are welcome. Before you write code, read [how to contribute](https://github.com/ConnKit/connkit/blob/main/CONTRIBUTING.md): code from others cannot go into the relay yet.
