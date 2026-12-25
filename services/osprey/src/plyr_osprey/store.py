"""next's Postgres, as the worker sees it: indexed records in, review flags out.

two walks, each with its own cursor in plyr_moderation.rule_cursors, and the
holds:

- `tracks` walks plyr_index.track_records in (ready_at_us, record_uri) order,
  so an edited track comes round again. a track is ready when it was indexed
  or, for audio that lives only as a PDS blob (a record written straight to
  its PDS), when next's verified copy of that blob landed: the copy is what
  next plays and what gets scanned, so such a track comes round again then.
- `covers` walks the cover art of tracks and albums/playlists in
  (indexed_at_us, record_uri) order, however the record was written.
- `holds` has no cursor: it comes back to tracks held for scan budget
  (plyr_moderation.scan_holds) once their day has turned over, before the
  walks take on anything new.

the flags for a record, its scan and the cursor move in one transaction, so a
crash re-runs a record rather than skipping it. index times are read before the
row commits, and more than one process writes them, so a walk leaves the last
SETTLE_US alone: past that, no earlier row can still turn up behind the cursor.
a record that keeps failing is
passed over after MAX_ATTEMPTS runs, so one bad file can't stall the queue. audio
on someone else's server gets one: a dead link there must not make others wait.
"""

import time
from collections.abc import Sequence
from dataclasses import dataclass, replace
from typing import Any
from urllib.parse import parse_qs, urlsplit

import psycopg2
import psycopg2.extensions

from plyr_osprey.image_scan import NEXT_IMAGES

MAX_ATTEMPTS = 3
SETTLE_US = 120_000_000

# prod's image bucket: only prod's upload API puts covers there, and it scans them
PROD_IMAGES = ('https://images.plyr.fm/', 'https://pub-7ea7ea9a6f224f4f8c0321a2bb008c5a.r2.dev/')

# where the rules expect plyr.fm's own audio (InStore in rules/rules/index.sml)
STORE_AUDIO = 'https://plyr-next-audio.n8-3e9.workers.dev/'

# audio plyr.fm already stores, whose blob is never copied (the backend's
# public_media.held_audio_prefixes)
HELD_AUDIO = [
    'https://audio.plyr.fm/%',
    'https://pub-d4ed8a1e39d44dac85263d86ad5676fd.r2.dev/%',
    f'{STORE_AUDIO}%',
    'https://media.plyr.fm/%',
]

SELECT_CURSOR = 'SELECT indexed_at_us, record_uri FROM plyr_moderation.rule_cursors WHERE name = %s'

START_CURSOR = """
INSERT INTO plyr_moderation.rule_cursors (name, indexed_at_us, record_uri)
VALUES (%s, %s, '') ON CONFLICT (name) DO NOTHING
"""

# the audio is the address next plays: its verified copy of the record's blob
# (the blob mirror's origin, as playback picks it), else the record's audioUrl
#
# a track's length is the record's, else the one next measured (as
# backend's duration_store.effectiveDuration reads it). how it counts
# toward its account's uploads is weighed as it comes up (Store.weigh_upload),
# after the track before it has been recorded
READY_TRACKS = """
WITH ready AS (
    SELECT t.record_uri, t.record_cid, t.owner_did, t.title, t.artist_name, t.record_created_at_us,
           coalesce(d.origin_url, t.audio_url) AS audio_url,
           greatest(t.indexed_at_us, coalesce(d.observed_at_us, 0)) AS ready_at_us,
           t.indexed_at_us,
           t.audio_blob_cid IS NOT NULL AND d.origin_url IS NULL
             AND NOT coalesce(t.audio_url LIKE ANY(%(held_audio)s), false) AS awaiting_copy,
           coalesce(t.duration_seconds, (SELECT m.duration_seconds FROM plyr_index.track_measured_durations m
                                         WHERE m.record_uri = t.record_uri AND m.record_cid = t.record_cid)) AS duration
    FROM plyr_index.track_records t
    LEFT JOIN plyr_index.track_delivery_origins d
      ON d.record_uri = t.record_uri AND d.artifact_cid = t.audio_blob_cid
     AND d.service = 'r2' AND d.verification = 'verified_blob_cid'
    WHERE NOT t.deleted AND t.collection = %(collection)s
)
SELECT r.record_uri, r.record_cid, r.owner_did, r.title, r.audio_url, r.ready_at_us,
       coalesce(a.handle, ''), coalesce(a.display_name, ''),
       EXISTS (SELECT 1 FROM plyr_moderation.scans s
               WHERE s.record_uri = r.record_uri AND s.audio_url = r.audio_url),
       least(greatest(coalesce(r.duration, 0), 0), 86400)::int,
       0,
       coalesce(r.artist_name, ''),
       r.record_created_at_us,
       r.awaiting_copy
FROM ready r
LEFT JOIN plyr_index.actor_identities a ON a.did = r.owner_did
"""

SELECT_TRACKS = (
    READY_TRACKS
    + """
WHERE (r.ready_at_us, r.record_uri) > (%(at)s, %(uri)s) AND r.ready_at_us <= %(settled)s
ORDER BY r.ready_at_us, r.record_uri
LIMIT %(limit)s
"""
)

# held tracks whose day has turned over, oldest hold first
SELECT_HELD = (
    READY_TRACKS
    + """
JOIN plyr_moderation.scan_holds h ON h.record_uri = r.record_uri
WHERE h.retry_at_us <= %(now)s
ORDER BY h.held_at, r.record_uri
LIMIT %(limit)s
"""
)

HOLD = """
INSERT INTO plyr_moderation.scan_holds (record_uri, owner_did, retry_at_us)
VALUES (%s, %s, plyr_quota.window_end_us('scan_seconds'))
ON CONFLICT (record_uri) DO UPDATE SET retry_at_us = EXCLUDED.retry_at_us
"""

RELEASE_HOLD = 'DELETE FROM plyr_moderation.scan_holds WHERE record_uri = %s'

# a held track that was deleted has nothing left to scan or to keep out of discovery
DROP_GONE_HOLDS = """
DELETE FROM plyr_moderation.scan_holds h
WHERE NOT EXISTS (SELECT 1 FROM plyr_index.track_records t
                  WHERE t.record_uri = h.record_uri AND t.collection = %(collection)s AND NOT t.deleted)
"""

COUNT_HOLD_ATTEMPT = """
UPDATE plyr_moderation.scan_holds SET attempts = attempts + 1 WHERE record_uri = %s RETURNING attempts
"""

RECORD_OUTCOME = 'SELECT plyr_quota.record_outcome(%s, %s)'

# the volume rule counts each track once, when the worker first sees it
# (plyr_moderation.uploads, migration 0076), never by when next last indexed it:
# a reconcile or reprojection moves indexed_at_us on every track it touches
SEEN_UPLOAD = 'SELECT audio_url FROM plyr_moderation.uploads WHERE record_uri = %s'

COUNT_UPLOADS = """
SELECT count(*) FROM plyr_moderation.uploads
WHERE owner_did = %s AND counted AND seen_at_us > %s AND record_uri <> %s
"""

# the highest step (20, 100, 500) the volume rule flagged on the account in the
# day, as its own reason states it, so a step is flagged once a day
FLAGGED_STEP = """
SELECT coalesce(max(substring(reason FROM '^([0-9]+) tracks')::int), 0) FROM plyr_moderation.events
WHERE subject_uri = %s AND actor = 'rule:volume' AND action = 'flagged_by_rule'
  AND created_at > clock_timestamp() - interval '1 day'
"""

RECORD_UPLOAD = """
INSERT INTO plyr_moderation.uploads (record_uri, owner_did, seen_at_us, counted)
VALUES (%s, %s, %s, %s) ON CONFLICT (record_uri) DO NOTHING
"""

# the audio the rules last settled for the track, so an edit that swaps it is told
# from one that doesn't (migration 0087)
SETTLE_AUDIO = """
UPDATE plyr_moderation.uploads SET audio_url = %(audio)s
WHERE record_uri = %(uri)s AND audio_url IS DISTINCT FROM %(audio)s
"""

DAY_US = 86_400_000_000

# a track names its cover as imageUrl (next writes the cover's getBlob URL
# there); an album or playlist names it as imageBlob
SELECT_COVERS = """
WITH covers AS (
    SELECT record_uri, record_cid, owner_did, coalesce(title, '') AS title, image_url, NULL::text AS blob_cid,
           indexed_at_us
    FROM plyr_index.track_records
    WHERE NOT deleted AND collection = %s AND image_url IS NOT NULL
    UNION ALL
    SELECT record_uri, record_cid, owner_did, coalesce(name, ''), NULL, cover_blob_cid, indexed_at_us
    FROM plyr_index.list_records
    WHERE NOT deleted AND collection = %s AND cover_blob_cid IS NOT NULL
)
SELECT c.record_uri, c.record_cid, c.owner_did, c.title, c.image_url, c.blob_cid, c.indexed_at_us,
       coalesce(a.handle, ''), coalesce(a.display_name, '')
FROM covers c
LEFT JOIN plyr_index.actor_identities a ON a.did = c.owner_did
WHERE (c.indexed_at_us, c.record_uri) > (%s, %s) AND c.indexed_at_us <= %s
ORDER BY c.indexed_at_us, c.record_uri
LIMIT %s
"""

SCANNED_COVERS = """
SELECT record_uri, image_url FROM plyr_moderation.image_scans
WHERE (record_uri, image_url) IN (SELECT * FROM unnest(%s::text[], %s::text[]))
"""

INSERT_FLAG = """
INSERT INTO plyr_moderation.events (subject_uri, action, actor, reason)
VALUES (%s, %s, %s, %s)
"""

# one review per record, however often it comes round and fails again. flagged as a
# rule's, not a scan's: nothing was heard, so the scan rules have nothing to judge
INSERT_UNSCANNED = """
INSERT INTO plyr_moderation.events (subject_uri, action, actor, reason)
SELECT %(uri)s, 'flagged_by_rule', 'rule:unscanned', %(reason)s
WHERE NOT EXISTS (SELECT 1 FROM plyr_moderation.events
                  WHERE subject_uri = %(uri)s AND actor = 'rule:unscanned')
"""

INSERT_SCAN = """
INSERT INTO plyr_moderation.scans (record_uri, record_cid, audio_url, recordings_found)
VALUES (%s, %s, %s, %s)
ON CONFLICT (record_uri, audio_url) DO NOTHING
"""

INSERT_IMAGE_SCAN = """
INSERT INTO plyr_moderation.image_scans (record_uri, record_cid, image_url, violations)
VALUES (%s, %s, %s, %s)
ON CONFLICT (record_uri, image_url) DO NOTHING
"""

ADVANCE = """
UPDATE plyr_moderation.rule_cursors
SET indexed_at_us = %s, record_uri = %s, attempts = 0, updated_at = clock_timestamp()
WHERE name = %s
"""

COUNT_ATTEMPT = """
UPDATE plyr_moderation.rule_cursors
SET attempts = attempts + 1, updated_at = clock_timestamp()
WHERE name = %s
RETURNING attempts
"""


@dataclass(frozen=True)
class IndexedTrack:
    uri: str
    cid: str
    did: str
    title: str
    audio_url: str | None
    ready_at_us: int
    handle: str
    display_name: str
    # this audio was fingerprinted on an earlier pass (the record was edited)
    scanned_before: bool
    # 0 when next doesn't know it yet
    duration_seconds: int = 0
    # the uploader's tracks counted in the day up to and including this one, when
    # this track is a new upload (Store.weigh_upload); 0 when it isn't
    recent_uploads: int = 0
    # the artist the track credits, which can differ from the account's name
    artist_name: str = ''
    # the record's createdAt; None for a closed track, whose record lives in a space
    created_at_us: int | None = None
    # the record's blob hasn't been copied yet, so audio_url isn't what will play
    awaiting_copy: bool = False
    # the highest volume step already flagged on the account in the day
    volume_step: int = 0
    # the worker has no record of this track from before, whatever date it carries
    first_seen: bool = False
    # the worker knows this track, but not with this audio
    audio_changed: bool = False
    # how this track counts toward its account's uploads, once weighed:
    # (seen_at_us, counted), recorded with the rest when it's finished
    upload: tuple[int, bool] | None = None

    cursor = 'tracks'
    action_name = 'track'
    held = False

    def action_data(self) -> dict[str, Any]:
        return {
            'uri': self.uri,
            'cid': self.cid,
            'did': self.did,
            'title': self.title,
            'audio_url': self.audio_url,
            'handle': self.handle,
            'display_name': self.display_name,
            'scanned_before': self.scanned_before,
            'duration_seconds': self.duration_seconds,
            'recent_uploads': self.recent_uploads,
            'volume_step': self.volume_step,
            'first_seen': self.first_seen,
            'audio_changed': self.audio_changed,
            'artist_name': self.artist_name,
            'held': self.held,
            'awaiting_copy': self.awaiting_copy,
        }


@dataclass(frozen=True)
class HeldTrack(IndexedTrack):
    """a track held for scan budget, come round again once its day turned over.
    it has no cursor: the hold is what brings it back."""

    cursor = 'holds'
    held = True


@dataclass(frozen=True)
class IndexedCover:
    """the cover art of a track or an album/playlist record."""

    uri: str
    cid: str
    did: str
    title: str
    # what next shows; None when it isn't next's to scan (prod's bucket, not https)
    cover_url: str | None
    ready_at_us: int
    handle: str
    display_name: str
    scanned_before: bool

    cursor = 'covers'
    action_name = 'cover'

    def action_data(self) -> dict[str, Any]:
        return {
            'uri': self.uri,
            'cid': self.cid,
            'did': self.did,
            'title': self.title,
            'cover_url': self.cover_url,
            'handle': self.handle,
            'display_name': self.display_name,
            'scanned_before': self.scanned_before,
        }


Indexed = IndexedTrack | IndexedCover


TID_ALPHABET = '234567abcdefghijklmnopqrstuvwxyz'


def tid_us(uri: str) -> int | None:
    """when a record's TID rkey says it was made, in microseconds; None if the rkey isn't a TID."""
    rkey = uri.rsplit('/', 1)[-1]
    if len(rkey) != 13 or any(c not in TID_ALPHABET for c in rkey) or rkey[0] not in TID_ALPHABET[:16]:
        return None
    value = 0
    for c in rkey:
        value = value * 32 + TID_ALPHABET.index(c)
    return value >> 10


def cover_url(image_url: str | None, blob_cid: str | None, did: str) -> str | None:
    """the address next shows a cover at, as backend's public_media.canonicalImage
    moves it: a PDS blob is served (and checked against its CID) by next's cover worker."""
    if blob_cid:
        return f'{NEXT_IMAGES}{blob_cid}?did={did}'
    if not image_url or not image_url.startswith('https://') or image_url.startswith(PROD_IMAGES):
        return None
    parts = urlsplit(image_url)
    if parts.path.endswith('/xrpc/com.atproto.sync.getBlob'):
        query = parse_qs(parts.query)
        blob_did, cid = query.get('did', [''])[0], query.get('cid', [''])[0]
        if blob_did.startswith('did:') and cid:
            return f'{NEXT_IMAGES}{cid}?did={blob_did}'
    return image_url


@dataclass(frozen=True)
class Flag:
    subject: str
    action: str
    actor: str
    reason: str


def plain_dsn(url: str) -> str:
    """drop a SQLAlchemy driver suffix (postgresql+psycopg://) that libpq doesn't read."""
    scheme, sep, rest = url.partition('://')
    return f'{scheme.split("+", 1)[0]}{sep}{rest}'


def unscanned(item: Indexed, attempts: int) -> dict[str, str]:
    what = 'cover' if isinstance(item, IndexedCover) else 'audio'
    tries = '1 try' if attempts == 1 else f'{attempts} tries'
    return {'uri': item.uri, 'reason': f"its {what} couldn't be checked after {tries}"}


class Store:
    def __init__(
        self, dsn: str, collection: str, list_collection: str = 'fm.plyr.list', settle_us: int = SETTLE_US
    ) -> None:
        self._settle_us = settle_us
        self._dsn = plain_dsn(dsn)
        self._collection = collection
        self._list_collection = list_collection
        self._conn: psycopg2.extensions.connection | None = None

    def _connection(self) -> psycopg2.extensions.connection:
        if self._conn is None or self._conn.closed:
            # a connection that dies without a word would otherwise be waited on forever
            self._conn = psycopg2.connect(
                self._dsn,
                application_name='plyr-next-osprey',
                keepalives_idle=30,
                keepalives_interval=10,
                keepalives_count=3,
                tcp_user_timeout=60_000,
            )
        return self._conn

    def close(self) -> None:
        if self._conn is not None and not self._conn.closed:
            self._conn.close()

    def _settled(self) -> int:
        return time.time_ns() // 1000 - self._settle_us

    def cursor_position(self, name: str, start_at_us: int | None = None) -> tuple[int, str]:
        """where a walk resumes. a first run starts now (or at start_at_us), not at the
        beginning of the catalog."""
        conn = self._connection()
        with conn, conn.cursor() as cur:
            start = start_at_us if start_at_us is not None else time.time_ns() // 1000
            cur.execute(START_CURSOR, (name, start))
            cur.execute(SELECT_CURSOR, (name,))
            row = cur.fetchone()
        assert row is not None
        return int(row[0]), str(row[1])

    def tracks_after(self, position: tuple[int, str], limit: int) -> list[IndexedTrack]:
        conn = self._connection()
        with conn, conn.cursor() as cur:
            cur.execute(
                SELECT_TRACKS,
                {
                    'collection': self._collection,
                    'held_audio': HELD_AUDIO,
                    'at': position[0],
                    'uri': position[1],
                    'settled': self._settled(),
                    'limit': limit,
                },
            )
            rows = cur.fetchall()
        return [IndexedTrack(*row) for row in rows]

    def held_due(self, limit: int) -> list[IndexedTrack]:
        conn = self._connection()
        with conn, conn.cursor() as cur:
            cur.execute(DROP_GONE_HOLDS, {'collection': self._collection})
            cur.execute(
                SELECT_HELD,
                {
                    'collection': self._collection,
                    'held_audio': HELD_AUDIO,
                    'now': time.time_ns() // 1000,
                    'limit': limit,
                },
            )
            rows = cur.fetchall()
        return [HeldTrack(*row) for row in rows]

    def weigh_upload(self, track: IndexedTrack, now_us: int | None = None) -> IndexedTrack:
        """how a track counts toward its account's uploads for the volume rule.

        a track counts once, the first time the worker sees it, and only if its
        record was made in the day before (its createdAt, else its rkey's TID): a
        record next meets late (a backfill, an account indexed for the first time)
        or meets again (a reconcile, a reprojection, an edit) isn't an upload burst.
        weighed as the track comes up, so the count includes every track recorded
        before it.

        `first_seen` and `audio_changed` are the worker's own memory, not the record's
        word: they decide whether audio hosted elsewhere is scanned (rules/index.sml)."""
        if track.held:
            return track
        now = now_us if now_us is not None else time.time_ns() // 1000
        conn = self._connection()
        with conn, conn.cursor() as cur:
            cur.execute(SEEN_UPLOAD, (track.uri,))
            known = cur.fetchone()
            if known is not None:
                return replace(track, recent_uploads=0, audio_changed=known[0] != track.audio_url)
            made = track.created_at_us if track.created_at_us is not None else tid_us(track.uri)
            if made is None or made <= now - DAY_US:
                return replace(track, recent_uploads=0, first_seen=True, upload=(now, False))
            cur.execute(COUNT_UPLOADS, (track.did, now - DAY_US, track.uri))
            row = cur.fetchone()
            earlier = int(row[0]) if row else 0
            cur.execute(FLAGGED_STEP, (track.did,))
            row = cur.fetchone()
            step = int(row[0]) if row else 0
        return replace(track, recent_uploads=earlier + 1, volume_step=step, first_seen=True, upload=(now, True))

    def covers_after(self, position: tuple[int, str], limit: int) -> list[IndexedCover]:
        conn = self._connection()
        with conn, conn.cursor() as cur:
            cur.execute(
                SELECT_COVERS,
                (self._collection, self._list_collection, position[0], position[1], self._settled(), limit),
            )
            rows = cur.fetchall()
            found = [
                (uri, cid, did, title, cover_url(image, blob, did), at, handle, name)
                for uri, cid, did, title, image, blob, at, handle, name in rows
            ]
            scanned: set[tuple[str, str]] = set()
            pairs = [(row[0], row[4]) for row in found if row[4]]
            if pairs:
                cur.execute(SCANNED_COVERS, ([p[0] for p in pairs], [p[1] for p in pairs]))
                scanned = {(str(a), str(b)) for a, b in cur.fetchall()}
        return [IndexedCover(*row, (row[0], row[4]) in scanned) for row in found]

    def after(self, cursor: str, position: tuple[int, str], limit: int) -> Sequence[Indexed]:
        if cursor == HeldTrack.cursor:
            return self.held_due(limit)
        return (
            self.tracks_after(position, limit) if cursor == IndexedTrack.cursor else self.covers_after(position, limit)
        )

    def finish(self, item: Indexed, flags: Sequence[Flag], scanned: list[str] | None, held: bool = False) -> None:
        """record what the rules found for one record and move its cursor past it.

        a track the rules held for scan budget is held (or held again) until the
        day turns over; any other track's hold is gone, so it is back in discovery.
        """
        conn = self._connection()
        with conn, conn.cursor() as cur:
            for flag in flags:
                cur.execute(INSERT_FLAG, (flag.subject, flag.action, flag.actor, flag.reason or None))
            if scanned is not None:
                if isinstance(item, IndexedTrack) and item.audio_url:
                    cur.execute(INSERT_SCAN, (item.uri, item.cid, item.audio_url, len(scanned)))
                    cur.execute(RECORD_OUTCOME, (item.did, len(scanned) == 0))
                elif isinstance(item, IndexedCover) and item.cover_url:
                    cur.execute(INSERT_IMAGE_SCAN, (item.uri, item.cid, item.cover_url, len(scanned)))
            if isinstance(item, IndexedTrack):
                if item.upload is not None:
                    cur.execute(RECORD_UPLOAD, (item.uri, item.did, *item.upload))
                if held:
                    cur.execute(HOLD, (item.uri, item.did))
                else:
                    cur.execute(RELEASE_HOLD, (item.uri,))
                    if item.audio_url and not item.awaiting_copy:
                        cur.execute(SETTLE_AUDIO, {'uri': item.uri, 'audio': item.audio_url})
            if not isinstance(item, HeldTrack):
                cur.execute(ADVANCE, (item.ready_at_us, item.uri, item.cursor))

    def failed(self, item: Indexed) -> bool:
        """count a failed run on the record at its cursor. returns whether it was passed over.

        a held track that keeps failing loses its hold, like a track passed over
        on the walk: it isn't scanned, and discovery no longer waits for it. either
        way a review opens, so a person can look at what no scan could."""
        conn = self._connection()
        with conn, conn.cursor() as cur:
            if isinstance(item, HeldTrack):
                cur.execute(COUNT_HOLD_ATTEMPT, (item.uri,))
                row = cur.fetchone()
                if row and int(row[0]) < MAX_ATTEMPTS:
                    return False
                cur.execute(RELEASE_HOLD, (item.uri,))
                cur.execute(INSERT_UNSCANNED, unscanned(item, int(row[0]) if row else 0))
                return True
            cur.execute(COUNT_ATTEMPT, (item.cursor,))
            row = cur.fetchone()
            attempts = int(row[0]) if row else 0
            elsewhere = isinstance(item, IndexedTrack) and not (item.audio_url or STORE_AUDIO).startswith(STORE_AUDIO)
            if attempts < (1 if elsewhere else MAX_ATTEMPTS):
                return False
            cur.execute(ADVANCE, (item.ready_at_us, item.uri, item.cursor))
            cur.execute(INSERT_UNSCANNED, unscanned(item, attempts))
        return True
