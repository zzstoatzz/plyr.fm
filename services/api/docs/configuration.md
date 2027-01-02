# configuration

Every role is the same binary. `MODE`, or the Fly process group, picks one:
`api`, `ingester`, `jams`, `account_reconciler`,
`catalog_reconciler`, `mirror` or `repair`. The live values are in
[fly.canary.toml](../fly.canary.toml) and [fly.jams.toml](../fly.jams.toml);
secrets are set on the Fly apps.

## every role

| variable | purpose |
|---|---|
| `TRACK_`, `LIST_`, `PROFILE_`, `LIKE_COLLECTION_NSID` | the record types to index; required |
| `COMMENT_COLLECTION_NSID` | comments; defaults to the like collection's namespace |
| `DATABASE_URL` | Postgres. Workers use `WORKER_DATABASE_URL` when it is set |
| `DATABASE_ROLE` | the login startup must find itself using |
| `DATABASE_POOL_SIZE` | default 8 |
| `INDEX_MODE` | `required` by default. `disabled` is for tests; `/ready` then answers 503 |
| `PORT` | default 8001 |
| `LOGFIRE_WRITE_TOKEN` | sends [traces](../../../docs/internal/tools/logfire.md); without it nothing is sent |

## api

| variable | purpose |
|---|---|
| `MAX_CONNECTIONS`, `HANDLER_THREADS` | open connections (1024) and handler threads (64) |
| `REQUEST_TIMEOUT_SECONDS`, `KEEPALIVE_TIMEOUT_SECONDS` | time to send one request (10) and to sit idle (75) |
| `LIST_TTL_SECONDS` | how long each server keeps the lists everyone shares (0, never). See [how long a removal takes](moderation.md#how-long-a-removal-takes-to-show) |
| `CORS_ALLOWED_ORIGINS` | exact origins for credentialed and service-authed calls. Public reads answer any origin |
| `PUBLIC_SERVICE_DID` | the service name sign-in grants use |
| `OAUTH_CLIENT_SIGNING_KEY`, `OAUTH_CONFIDENTIAL_CLIENT_ID`, `OAUTH_SIGNER_ORIGIN` | signs client assertions for [remembered sign-in](https://docs.plyr.fm/remembered-sign-in/). Never replace the key: sessions are bound to it |
| `MODERATION_OPERATOR_DIDS` | fixed operators with queue and agent access |
| `MODERATION_GROUP_HOST`, `MODERATION_GROUP_HOST_DID`, `MODERATION_GROUP_DID` | optional [moderation group](moderation.md#admitting-moderators), all three together |
| `LABELER_DID`, `LABELER_SIGNING_KEY` | who labels are signed as, and with what |

## permissioned spaces

| variable | purpose |
|---|---|
| `SPACE_SERVICE_DID`, `SPACE_SERVICE_ENDPOINT` | the service DID and its https origin; turns on `checkAccess` and notifications |
| `SPACE_SERVICE_ID` | the DID document fragment, default `plyr_space` |
| `SPACE_TYPE_NSID` | the space type plyr.fm manages |
| `SUPPORT_TRUSTED_BROKERS` | brokers whose payment proofs count when a policy names none |
| `RECEIPT_PROVIDERS`, `RECEIPT_ARTISTS` | which stores' receipts are checked, and for whom (`*` for everyone) |
| `PLC_DIRECTORY_URL` | default `https://plc.directory` |

## ingester

| variable | purpose |
|---|---|
| `INGEST_STREAM_HOSTS` | jetstream hosts, in failover order |
| `INGEST_SECOND_STREAM_HOSTS` | a second list, listened to at the same time as the first. unset, there is one feed |
| `INGEST_SHARE_STREAM_HOSTS` | where the whole network is read for links to tracks (shares). unset, none are found |
| `INGEST_REPAIR_DID` | the one account `MODE=repair` rebuilds |
| `CATALOG_DISCOVERY_RELAY` | a relay to ask for repositories plyr.fm hasn't seen |
| `MIRROR_BASE_URL`, `MIRROR_UPLOAD_TOKEN`, `MIRROR_KEY_PREFIX` | the [audio worker](../../audio) copies go to; unset, nothing is mirrored |
| `CLOSED_FILES_GO_FROM` | a date. files that stopped being served since then are deleted 30 days after no track needs them; unset, none are. replaced audio past an artist's 10 GB goes either way |
| `IDENTITY_TYPEAHEAD_URL`, `IDENTITY_REFRESH_SECONDS` | where handles and avatars come from, and how often |
| `ACCOUNT_CHECK_*` | how often `account_reconciler` rechecks an account, retries, and leases work |

## jams

| variable | purpose |
|---|---|
| `JAM_REDIS_URL` | Redis, which holds the live rooms and queues |
| `JAM_SERVICE_AUDIENCE`, `JAM_PREVIOUS_SERVICE_AUDIENCE` | the names it accepts in service JWTs |
| `JAM_JOIN_METHOD`, `JAM_SPACE_TYPE`, `JAM_PUBLIC_URL` | the join method, the space type for rooms, and its own address |
| `UPLOAD_BASE_URL`, `UPLOAD_CAPABILITY_SECRET`, `UPLOAD_PROCESSING_ENABLED` | [large uploads](large-upload.md) and [processing](upload-processing.md) |
| `DOWNLOAD_AUTH_BUDGET_MS` | shortens the 15 s [download check](download-policy.md) |
