# backend

## boundaries

- Keep `src/api/` responsible for HTTP dispatch and response mapping. Put
  catalog use cases in `src/internal/application/`, using the existing store
  interfaces; keep SQL and connection handling in their concrete adapters.
  Wire dependencies at startup rather than opening stores from handlers.
- Keep domain and protocol decisions independent of HTTP and database clients.
  For coordinator changes, preserve the separation between
  `src/internal/coordinator/server.zig` (sockets and HTTP), the room
  model/protocol in `src/internal/jams/` and its persistence modules;
  do not put queue transition
  rules in socket handlers or implement them again in a store.
- Never assume one server, in any service: what must be true lives in Postgres,
  Redis or a Durable Object, never in one process's memory, and background work
  is claimed or safe to run twice. Read
  [many servers](docs/design.md#many-servers) before adding a cache, a counter,
  a limit, a lock, a timer or a cursor.
- Keep discovery, verification and projection distinct. Ingestion transports
  supply candidates and proofs; the projection verifier establishes authority
  before a store applies changes. Preserve atomic commit/snapshot application.
  A failed or partial fetch must never authorize deletion; see
  [collection proofs](docs/collection-proofs.md).
- Verify service JWTs only through `src/internal/atproto/service_auth.zig`.
  Fetch from PDS or DID hosts only through `src/internal/net/`. Each table has
  one writing module; see [structure](docs/structure.md).
- Extend the owning subsystem and its interface before adding another service
  or shared utility. Extract a responsibility when it has an independent
  contract; do not scatter one operation across forwarding-only modules.

## checks

From the repository root, run `just backend check` (it needs
[prek](https://github.com/j178/prek), which runs `zig fmt` and
[tidy](https://tangled.org/zzstoatzz.io/tidy)) and, for HTTP or
`scripts/` changes, `just backend check-scripts`. Changes to Postgres adapters
also require `just backend test-postgres`; Redis coordination requires
`just backend test-redis` and `just backend test-play-http`. Use the dedicated disposable
services these recipes configure, never a deployment database for tests.

A contract about shared state is tested on two servers at once: wrap it in
`scripts/two_servers.py`, as `scripts/test_play_http.py` does.

Test application outcomes through store interfaces and persistence semantics
against the real adapters. For untrusted-input or state-machine changes,
extend the existing property harness with a regression for the failure mode;
commands and replay instructions are in [testing](docs/testing.md).
