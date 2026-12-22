# upload processing

Lossless, Ogg and WebM uploads keep their original and get an MP3 copy for
playback. This is the contract between the coordinator, the audio Worker and the
converter in [services/processing](../../services/processing).

## ownership and publication

The client reserves one canonical record URI before uploading, and alone writes
that record. The audio owner's Durable Object retains the immutable source,
processing recipe, output reservation, attempts and receipts. The zig executor
(`services/processing`) runs disposable attempts; it owns no PDS credentials.

Source admission remains 1.5 GiB. Processing uses `mp3-320k-44100-v1`.
Source bytes plus the explicitly admitted output budget count against the
owner's unfinished-storage quota. Compressed input does not bound output size.
Output exceeding its budget fails without publishing a truncated rendition;
the original and the same record reservation remain recoverable.

The ordinary `audioUrl` serves the rendition only after canonical activation.
A service-owned `/original` endpoint serves the retained original as an
attachment, with HEAD/Range support and the same publication gate. The service
manifest advertises its type, name and size. Both copies become public together
under `downloadPolicy: open`; consent must state public permanence. No UUID is
placed in `originalFileId`, no new lexicon field is introduced, and no blob is
fabricated. The original reference is service metadata, not portable metadata
inside the canonical record. Protected/restricted processing is separate work.

## execution protocol

The DO persists a generation and lease before dispatching a small authenticated
start request. Its immutable attempt includes upload ID, generation, exact source
size, output budget and recipe. A per-attempt capability authorizes only that
generation's source, heartbeat, output parts and completion; it is never logged
or sent to the client. The transcoder callback origin is configured, never
supplied as an arbitrary request URL.

The executor pulls the source into a temporary file, encodes to a second temporary file,
and uploads sequential 10 MiB output parts. It never buffers a whole file.
Part sizes and hashes are checked before R2 receipts become authoritative.
Completion includes exact output size, integer duration and the complete ordered
part set. It probes only its generated MP3, with a separate 15-second deadline
and at most 64 bytes of stdout. Duration rounds to seconds for the existing track
field; it is service metadata until the client writes the canonical record.
The DO reconciles lost part/completion replies through persisted digests and
R2 object metadata before making the rendition ready.

One execution slot bounds executor resource use. Duplicate active dispatches are
idempotent; other attempts receive a retryable busy response. Heartbeats extend
the DO lease. Loss of authority stops the attempt and kills ffmpeg. An expired
lease permits a fresh generation; stale callbacks cannot change that generation.
Executor restarts can require re-encoding, but never a new canonical record key.
Automatic attempts are bounded, followed by explicit retry. Alarms do short
lease/reconciliation/dispatch work, never wait for an encode.

The owner allows three automatic generations. Each has a 90-second lease and
is checked every 30 seconds; an authenticated heartbeat renews the lease within
the two-hour attempt lifetime. A failed generation must finish multipart/object
cleanup before another can consume its output reservation. Lost abort replies
retain that reservation until cleanup succeeds or R2 explicitly reports
`NoSuchUpload` (10024). An unavailable bucket or an absent object alone does not
prove the multipart upload is gone. The Worker recognizes the action-specific
error representation used by workerd; the documented absence code is listed in
[R2 errors](https://developers.cloudflare.com/r2/api/error-codes/).

User status keeps the same upload ID and canonical URI throughout `processing`.
It returns no playback URL until the rendition is ready. Explicit retry uses
`POST /v1/uploads/{ownerHash}/{uploadId}/retry-processing`; completed-source cancellation
still reports a recovery conflict and retains the original. Callback requests
use `/v1/processing/{uploadId}/{generation}/` followed by `source`, `heartbeat`,
`parts/{number}` or `complete`, with an owner/generation/expiry-bound capability
distinct from upload admission. No processing capability reaches the client.

The executor reports a bounded `failed` callback with either
`output_budget_exceeded` or `executor_failed`, never arbitrary error text.
The owner also records `lease_expired` when an unreported attempt loses its lease.
Only the active generation may report a failure; a completion already being
reconciled cannot be changed into a failure. Status exposes `processingFailure`.
Known output-budget exhaustion cleans partial output, retains the original and
reservation, stops automatic attempts and rejects explicit retry with the same
budget. Other failures retain bounded retries. If the failure callback cannot be
delivered, lease recovery still applies; it cannot infer an undelivered reason.
Increasing the immutable budget is not implemented and must not be advertised as
a recovery action.

Authenticated upload status includes `processingGeneration` once an attempt
exists. A fixture can retain its exact private rendition key
`processing/{ownerHash}/{uploadId}/{processingGeneration}` without recording a
capability. Published manifests distinguish processed uploads with
`processed: true`; raw uploads report false and need no original/rendition choice.

The executor's individual attempt deadline is two hours, with 20-second heartbeats and
a 15-second heartbeat request timeout. The owner must fence expired generations
and reject heartbeats after completion.

Before reading input, the executor checks available scratch filesystem bytes
against the entire admitted source plus output budget. One attempt may need
3 GiB of free scratch space, in addition to the image and other runtime files.
This check does not reserve the disk; a later I/O failure is recoverable.

Executor logs bind `scratch_available_bytes` before input and
`owned_scratch_peak_file_bytes` after encoding to the upload UUID and generation.
The latter sums the two monotonically growing source/output files' logical byte
lengths; it is owned scratch usage, not whole-machine peak disk or filesystem
allocation overhead. No media, credentials or capabilities enter these logs.
Successful cloud fixtures remove only their exact source and observed generation
after publication. Unfinished failures retain objects and their reservation
artifact for fenced diagnosis; never delete bytes under an active executor.

The encoder allows only file/pipe protocols and mp3, wav, flac, ogg, mov,
aac, aiff and matroska/webm demuxers.
Playlist/concat inputs are rejected. MOV external references and
absolute external paths retain ffmpeg's disabled defaults; the generic command
does not enable them. [FFmpeg documents these defaults](https://ffmpeg.org/ffmpeg-formats.html).
The regression verifies an HTTP-referencing manifest makes zero requests and a
local concat manifest cannot read another file.
The Docker build runs the executor tests with its pinned Zig 0.17.1 and static
ffmpeg 7.0.2, so host-toolchain results alone cannot satisfy the release check.

## runtime constraints

Cloudflare documents a default 100 MiB outbound DO request-body limit, which
streaming and multipart form encoding do not bypass. Therefore the executor pulls the
source rather than receiving a 1.5 GiB DO POST. DO alarms have a 15-minute wall
limit; `waitUntil` only adds 30 seconds after disconnect. R2 multipart streams
require known lengths, with uniform parts except the final part.

- [DO limits](https://developers.cloudflare.com/durable-objects/platform/limits/)
- [Workers invocation limits](https://developers.cloudflare.com/workers/platform/limits/)
- [R2 multipart API](https://developers.cloudflare.com/r2/api/workers/workers-api-reference/)

## executor and isolation

The executor is Zig 0.17 on httpz, like the backend. Losing the lease, a
stalled source (60 seconds with no bytes) or the two-hour deadline cancels the
transfer through `std.Io` cancellation, which interrupts blocked socket reads
and kills ffmpeg; per-callback deadlines work the same way. `zig build test`
runs the format, lease, budget and manifest fixtures against the real ffmpeg,
and `zig build fuzz -Dhegel` runs property harnesses over the start request,
the callback origin and ffprobe output.

The executor is `services/processing`, deployed as the Fly app
`plyr-next-processing` by `.tangled/workflows/processing.yml`.

It refuses to start unless `FLY_APP_NAME=plyr-next-processing` and both
`NEXT_PROCESSING_ORIGIN` (the audio Worker's HTTPS origin) and
`NEXT_PROCESSING_AUTH_TOKEN` (at least 32 bytes, sent by the DO in
`X-Processing-Key`) are set.

The coordinator separately requires `UPLOAD_PROCESSING_ENABLED=true` before it
admits a recipe/output budget. The audio Worker requires
`PROCESSING_TRANSCODER_URL=https://plyr-next-processing.fly.dev/v1/processing`
and `PROCESSING_TRANSCODER_KEY` matching the executor token. Otherwise recipe
admission fails before source reservation. AIFF/AIF and WebM admission requires
processing; the existing direct-upload format contract remains unchanged.

The app keeps one machine running with auto-stop off: after its single inbound
dispatch an attempt has only outbound callback traffic, which does not keep a
Fly machine alive.

## paid processing seam

Processing may become a paid feature. Two places carry it without changing
the executor:

- Entitlement or quota: `authorize` in `backend/src/internal/uploads/admission.zig`
  verifies the owner's DID before it signs a claim carrying the recipe and
  output budget. A per-owner check belongs right after that verification; an
  owner without the entitlement gets no processing claim, so no attempt is ever
  dispatched for them. The executor knows no user identity by design.
- Metering: each finished attempt logs one `processing usage` line (upload ID,
  generation, recipe, source and output bytes, duration, download/encode/total
  milliseconds), and the owner DO keeps the rendition's size and duration per
  job. Billing would read the DO's records keyed by owner, not executor logs.

## secret

The executor's `NEXT_PROCESSING_AUTH_TOKEN` and the Worker's
`PROCESSING_TRANSCODER_KEY` are the same value. To rotate it, turn admission off
(`UPLOAD_PROCESSING_ENABLED` in `fly.jams.toml`), change both, deploy both and
turn it back on. Never delete bytes under an active attempt.
