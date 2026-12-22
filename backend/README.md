# backend

The plyr.fm API, written in Zig. It keeps an index of `fm.plyr.*` records in
Postgres and serves it as [XRPC methods](lexicons/unspecced) at `api.plyr.fm`.
Records live in people's own repositories; the apps write there directly, and
the API holds no sign-in for them.

## develop

From the repository root, with [just](https://just.systems), Zig, uv and Docker:

```sh
just check-api                  # build and unit tests
just backend test-postgres      # the SQL adapters, on a throwaway database
just backend test-redis         # the jam and queue stores
just backend test-read-http     # reads over HTTP
just backend run                # run a role (see configuration)
```

`just backend` lists the rest. [Testing](docs/testing.md) covers the property
harness and the OpenSSL flags a Mac needs.

## docs

- [how it works](docs/design.md): what is trusted, and how records get in
- [structure](docs/structure.md): roles, modules, and who writes each table
- [configuration](docs/configuration.md)
- [testing](docs/testing.md)
- [permissioned spaces](docs/space-access.md) and [downloads](docs/download-policy.md)
- [large uploads](docs/large-upload.md) and [processing](docs/upload-processing.md)
- [plays and totals](docs/play-accounting.md)
- [notifications](docs/notifications.md)
- [moderation](docs/moderation.md)
- [collection proofs](docs/collection-proofs.md)
- [tables a replay can't rebuild](docs/legacy-track-links.md)
