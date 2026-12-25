# testing

`just check-api` needs no services. The recipes below start their own
containers and refuse any database that isn't theirs.

| command | covers |
|---|---|
| `just backend test-postgres` | every SQL adapter, on real Postgres |
| `just backend test-redis` | jam and queue coordination |
| `just backend test-http` | the HTTP contract without a database |
| `just backend test-read-http` | catalog reads over HTTP, including a lost connection |
| `just backend rehearse-rebuild` | the public index dropped and read back from people's repositories ([how](rebuild-index.md)) |
| `just backend test-play-http` | plays, from request to stored count |
| `just backend test-upload-http`, `test-download-http`, `test-discovery-http` | those routes |
| `just backend smoke-next` | the live API, read-only |

Local product data starts as real records in a repository that the ingester or
`just backend repair-repo` reads. Insert rows directly only in adapter tests and
benchmarks.

## property harness

`zig build fuzz -Dhegel` (from `services/api`) checks the code that reads untrusted
input against a model or a reference. It uses libhegel through
[hegel-zig](https://tangled.org/zzstoatzz.io/hegel-zig), which needs Rust the
first time.

```sh
zig build fuzz -Dhegel                          # 100 cases per property
zig build fuzz -Dhegel -Dfuzz-cases=5000        # a longer search
zig build fuzz -Dhegel -Dfuzz-only=records      # one group
HEGEL_ZIG_REPLAY=<blob> zig build fuzz -Dhegel  # replay a reported failure
```

## OpenSSL on a Mac

Homebrew's OpenSSL isn't on the default path. Pass both options or neither:

```sh
zig build \
  -Dopenssl_include_path=/opt/homebrew/opt/openssl@3/include \
  -Dopenssl_lib_path=/opt/homebrew/opt/openssl@3/lib
```

## migrations

`just backend migrate` runs only against a database whose comment marks it as
plyr.fm's production or test one. A new database needs
`scripts/legacy_schema.sql` first, because early migrations import from tables
it creates.
