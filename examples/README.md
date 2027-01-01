# Examples

Web apps of two static pages each, without server code. [Play them](https://connkit.dev/docs/examples/) online, or run one from the root of the repository:

| Command | Folder | Shows |
| --- | --- | --- |
| `pnpm buzzer` | [`buzzer`](buzzer/src) | Typed events, validation, fair timing |
| `pnpm voting` | [`voting`](voting/src) | Votes that the relay counts, public state |
| `pnpm suggestions` | [`suggestions`](suggestions/src) | Written answers that the host reads in pages |
| `pnpm cards` | [`cards`](cards/src) | Private hands, a second host that takes over, React |

Add `--lan` to let phones on the same network join.

`<meta name="connkit-endpoint">` and `<meta name="connkit-app">` in a page name another relay and application. [`apps/examples`](../apps/examples) builds and publishes the [live examples](https://examples.connkit.dev/) with the SDK from the same commit on `main`.
