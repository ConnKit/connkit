# ConnKit

ConnKit is a planned multiplayer SDK and relay for live interactive applications. A host runs application logic while participants join from their own devices using a room code.

- [Technical specification](docs/specification.md) covers the SDK, protocol, timing and recovery.
- [Audience collections](docs/audience.md) describes polls, submissions and batch reads.
- [Implementation plan](docs/implementation-plan.md) defines milestones and release criteria.
- [Transport decision](docs/decisions/0001-transport.md) records why the relay uses `ws`, with a [reproducible comparison](prototypes/m0/README.md).
