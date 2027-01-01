# @connkit/protocol

> **Beta.** Names, limits and behaviour can [still change](https://connkit.dev/docs/project/status/).

The ConnKit wire format, version 1: JSON over HTTP and WebSocket. The package has types, validators, the error registry and [fixtures](fixtures) that do not depend on TypeScript. The SDK and the relay both use it. An app needs only [`@connkit/sdk`](https://connkit.dev/docs/reference/client/).

Use the protocol directly to connect a program for which there is no SDK:

- [Overview](https://connkit.dev/docs/protocol/overview/)
- [Write a client](https://connkit.dev/docs/protocol/write-a-client/)
- [Frames](https://connkit.dev/docs/protocol/frames/) and [HTTP](https://connkit.dev/docs/protocol/http/)

The fixtures are normative where they cover a case. `tests/conformance/fixtures.py` in the repository checks them without this package.

Copyright 2026 Matthew McCaskill. Licensed under [Apache-2.0](LICENSE).
