# logfire

Traces and errors go to the Logfire project `plyr-fm`. Everything is in one
table, `records`, queried with
[SQL](https://logfire.pydantic.dev/docs/guides/web-ui/explore/) in the UI or
through the Logfire MCP server.

## what is in it

The environment is named `next`; there is only one. Filter by `service_name`:

| service | records |
|---|---|
| `plyr-next-api` | a span per request, `space.*` spans for access checks, and playback problems the iOS app reports |
| `plyr-next-jams` | jams, queues, settings, terms, and `upload.*` spans |
| `plyr-next-ingester` | `ingester.heartbeat`, with stream lag, mirror backlog and label sync age |
| `plyr-next-<role>` | the other backend roles |

Request spans are named by method and route, with ids replaced by `{id}`. Health
checks aren't traced. Only warnings and errors are sent as logs; the rest is in
`fly logs`.

## columns

- `span_name`, `message`, `kind`, `level` (13 is a warning, 17 an error)
- `start_timestamp`, `duration` (seconds)
- `http_route`, `http_response_status_code`. `http_method` is empty; the method
  is `attributes->>'http.request.method'`
- `trace_id` joins everything one request did
- `otel_status_message` has the reason when a span failed
- `attributes` holds the rest as JSON: `attributes->>'upload.owner_did'`

Always bound `start_timestamp`. One query covers at most 14 days.

## queries

errors in the last day:

```sql
SELECT start_timestamp, service_name, span_name, message, otel_status_message
FROM records
WHERE start_timestamp > now() - interval '1 day' AND level >= 17
ORDER BY start_timestamp DESC
LIMIT 50
```

slowest routes:

```sql
SELECT http_route, count(*) AS n,
       round(approx_percentile_cont(duration, 0.95) * 1000) AS p95_ms
FROM records
WHERE start_timestamp > now() - interval '1 day'
  AND service_name = 'plyr-next-api' AND http_route IS NOT NULL
GROUP BY http_route
ORDER BY p95_ms DESC
LIMIT 20
```

one account's uploads:

```sql
SELECT start_timestamp, span_name, attributes->>'upload.state' AS state,
       attributes->>'upload.record_uri' AS track
FROM records
WHERE start_timestamp > now() - interval '7 days'
  AND attributes->>'upload.owner_did' = 'did:plc:...'
ORDER BY start_timestamp
```

slow starts and freezes from people who turned on the speed log in settings, web
and iPhone alike (`packages/core/src/speed-log.ts`). The message holds each
step's time; the `playback problem trail` rows with the same `request=` hold what
led up to it:

```sql
SELECT start_timestamp, message
FROM records
WHERE start_timestamp > now() - interval '1 day'
  AND service_name = 'plyr-next-api'
  AND (message LIKE '%error="slow start%' OR message LIKE '%error="no sound after%'
    OR message LIKE '%error="freeze %' OR message LIKE '%error="closed or crashed%')
ORDER BY start_timestamp DESC
```

how far behind the ingester is:

```sql
SELECT start_timestamp, attributes->>'stream.lag_seconds' AS lag,
       attributes->>'mirror.pending' AS mirror_pending
FROM records
WHERE start_timestamp > now() - interval '1 hour'
  AND span_name = 'ingester.heartbeat'
ORDER BY start_timestamp DESC
```
