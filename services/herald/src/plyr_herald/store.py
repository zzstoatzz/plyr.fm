"""The herald's state in next's database (migration 0066)."""

from dataclasses import dataclass

import psycopg
from psycopg.types.json import Jsonb

from .decisions import ANNOUNCED, FOLLOW_UPS, Event
from .queue import QUEUED, Entry
from .text import Segment
from .uploads import Upload

CURSOR = 'decisions'
BATCH = 50
# entries are numbered before they commit, and several servers write them: one this
# old has nothing earlier still on its way, so a cursor can't step over an entry
SETTLED = 'e.created_at < clock_timestamp() - make_interval(secs => %s)'
SETTLE_SECONDS = 10.0
UPLOADS_CURSOR = 'uploads'
# the live checks' own accounts, as services/api/src/internal/index/check_accounts.zig lists them
CHECK_DIDS = ['did:plc:mztj7zist7lpmn535vyd535u', 'did:plc:okjj4uukiw5mzizt34xlso7p']


@dataclass(frozen=True)
class Ref:
    uri: str
    cid: str
    root_uri: str
    root_cid: str


class Store:
    def __init__(self, conn: psycopg.Connection, dry_run: bool = False, settle_seconds: float = SETTLE_SECONDS) -> None:
        self.conn = conn
        self.settle_seconds = settle_seconds
        self.dry_run = dry_run

    def commit(self) -> None:
        """A dry run writes nothing: each step is rolled back instead."""
        if self.dry_run:
            self.conn.rollback()
        else:
            self.conn.commit()

    def cursor(self, name: str = CURSOR) -> int:
        """Where a job has got to in the log. A first run starts at the newest
        entry: earlier decisions were prod's to announce, or nobody's, and
        earlier queue entries were already in the queue."""
        row = self.conn.execute(
            'SELECT event_id FROM plyr_moderation.herald_cursor WHERE name = %s', (name,)
        ).fetchone()
        if row:
            return int(row[0])
        head = self.conn.execute('SELECT coalesce(max(id), 0) FROM plyr_moderation.events').fetchone()
        self.advance(int(head[0]), name)
        self.commit()
        return int(head[0])

    def advance(self, event_id: int, name: str = CURSOR) -> None:
        self.conn.execute(
            'INSERT INTO plyr_moderation.herald_cursor (name, event_id) VALUES (%s, %s) '
            'ON CONFLICT (name) DO UPDATE SET event_id = excluded.event_id, updated_at = clock_timestamp()',
            (name, event_id),
        )

    def uploads_cursor(self) -> int:
        """When the last upload told about was first seen, in microseconds. A
        first run starts now, so the catalog isn't announced."""
        row = self.conn.execute(
            'INSERT INTO plyr_moderation.herald_cursor (name, event_id) '
            'VALUES (%s, (extract(epoch FROM clock_timestamp()) * 1000000)::bigint) '
            'ON CONFLICT (name) DO UPDATE SET event_id = plyr_moderation.herald_cursor.event_id RETURNING event_id',
            (UPLOADS_CURSOR,),
        ).fetchone()
        self.commit()
        return int(row[0])

    def uploads_after(self, seen_at_us: int) -> list[Upload]:
        """New uploads the rules worker has seen since. It counts a track once,
        and only when its record was just made, so an edit, a reindex or a
        backfill is never told as new. Unlisted and private tracks are left out."""
        rows = self.conn.execute(
            'SELECT u.record_uri, t.title, coalesce(t.artist_name, a.display_name, u.owner_did), u.seen_at_us '
            'FROM plyr_moderation.uploads u '
            'JOIN plyr_index.track_records t ON t.record_uri = u.record_uri AND NOT t.deleted '
            'LEFT JOIN plyr_index.track_policies p ON p.record_uri = u.record_uri '
            'LEFT JOIN plyr_index.actor_identities a ON a.did = u.owner_did '
            'WHERE u.counted AND u.seen_at_us > %s AND u.owner_did <> ALL(%s) '
            "AND coalesce(p.visibility, t.record_json->>'visibility', 'public') NOT IN ('unlisted', 'private') "
            'ORDER BY u.seen_at_us, u.record_uri',
            (seen_at_us, CHECK_DIDS),
        ).fetchall()
        return [Upload(*row) for row in rows]

    def queue_entries_after(self, event_id: int) -> list[Entry]:
        """New reports and flags, the entries that put a subject in the queue,
        with the names the message gives them."""
        rows = self.conn.execute(
            'SELECT e.id, e.subject_uri, e.action, e.actor, e.reason_type, e.reason, '
            '  coalesce(t.title, l.name, si.display_name), coalesce(t.artist_name, oi.display_name), ri.display_name, l.list_type, '
            # closed since (the rules runner closes the obvious cases first): nobody needs to hear about it
            '  NOT EXISTS (SELECT 1 FROM plyr_moderation.events c WHERE c.subject_uri = e.subject_uri AND c.id > e.id '
            "    AND c.action IN ('acknowledged', 'override_allow', 'override_exclude')), "
            # what Claude made of it, when the rules runner's triage read it
            '  (SELECT v.note FROM plyr_moderation.rule_verdicts v WHERE v.subject_uri = e.subject_uri '
            "    AND v.rule = 'triage' AND v.opening_id >= e.id ORDER BY v.opening_id DESC LIMIT 1) "
            'FROM plyr_moderation.events e '
            'LEFT JOIN plyr_index.track_records t ON t.record_uri = e.subject_uri AND NOT t.deleted '
            'LEFT JOIN plyr_index.list_records l ON l.record_uri = e.subject_uri AND NOT l.deleted '
            'LEFT JOIN plyr_index.actor_identities si ON si.did = e.subject_uri '
            'LEFT JOIN plyr_index.actor_identities oi ON oi.did = coalesce(t.owner_did, l.owner_did) '
            'LEFT JOIN plyr_index.actor_identities ri ON ri.did = e.actor '
            f'WHERE e.id > %s AND e.action = ANY(%s) AND {SETTLED} ORDER BY e.id LIMIT %s',
            (event_id, sorted(QUEUED), self.settle_seconds, BATCH),
        ).fetchall()
        return [Entry(*row) for row in rows]

    def rule_closings_after(self, event_id: int) -> tuple[list[tuple[str, int]], int]:
        """What the written rules closed since the entry, most first, and the newest entry counted."""
        rows = self.conn.execute(
            'SELECT substr(e.actor, 6), count(*), max(e.id) FROM plyr_moderation.events e '
            "WHERE e.id > %s AND e.actor LIKE 'rule:%%' "
            f"AND e.action IN ('acknowledged', 'override_allow', 'override_exclude') AND {SETTLED} "
            'GROUP BY 1 ORDER BY 2 DESC, 1',
            (event_id, self.settle_seconds),
        ).fetchall()
        return [(rule, int(count)) for rule, count, _ in rows], max((int(r[2]) for r in rows), default=event_id)

    def waiting_count(self) -> int:
        row = self.conn.execute(
            'WITH closed AS (SELECT subject_uri, max(id) AS id FROM plyr_moderation.events '
            "  WHERE action IN ('acknowledged', 'override_allow', 'override_exclude') GROUP BY subject_uri) "
            'SELECT count(DISTINCT e.subject_uri) FROM plyr_moderation.events e '
            'LEFT JOIN closed c ON c.subject_uri = e.subject_uri '
            'WHERE e.action = ANY(%s) AND e.id > coalesce(c.id, 0)',
            (sorted(QUEUED | {'reopened'}),),
        ).fetchone()
        return int(row[0])

    def events_after(self, event_id: int) -> list[Event]:
        rows = self.conn.execute(
            'SELECT e.id, e.subject_uri, e.action, e.reason, e.label_value, '
            # the decision a clear withdraws: the subject's newest decision before it
            '  (SELECT p.action FROM plyr_moderation.events p WHERE p.subject_uri = e.subject_uri AND p.id < e.id '
            "   AND p.action IN ('override_allow', 'override_exclude', 'override_clear') ORDER BY p.id DESC LIMIT 1) "
            f'FROM plyr_moderation.events e WHERE e.id > %s AND e.action = ANY(%s) AND {SETTLED} ORDER BY e.id LIMIT %s',
            (event_id, sorted(ANNOUNCED | FOLLOW_UPS), self.settle_seconds, BATCH),
        ).fetchall()
        return [
            Event(
                id=r[0],
                subject_uri=r[1],
                action=r[2],
                reason=r[3],
                label_value=r[4],
                cleared=r[5] if r[2] == 'override_clear' and r[5] != 'override_clear' else None,
            )
            for r in rows
        ]

    def newest_entry(self) -> int:
        row = self.conn.execute('SELECT coalesce(max(id), 0) FROM plyr_moderation.events').fetchone()
        return int(row[0])

    def latest_post(self, kind: str, subject_uri: str) -> Ref | None:
        row = self.conn.execute(
            'SELECT uri, cid, root_uri, root_cid FROM plyr_moderation.herald_posts '
            'WHERE kind = %s AND subject_uri = %s ORDER BY id DESC LIMIT 1',
            (kind, subject_uri),
        ).fetchone()
        return Ref(*row) if row else None

    def list_kind(self, uri: str) -> str | None:
        row = self.conn.execute(
            'SELECT list_type FROM plyr_index.list_records WHERE record_uri = %s', (uri,)
        ).fetchone()
        return row[0] if row else None

    def record_post(self, kind: str, subject_uri: str, ref: Ref, event_id: int | None = None) -> None:
        self.conn.execute(
            'INSERT INTO plyr_moderation.herald_posts (kind, subject_uri, event_id, uri, cid, root_uri, root_cid) '
            'VALUES (%s, %s, %s, %s, %s, %s, %s)',
            (kind, subject_uri, event_id, ref.uri, ref.cid, ref.root_uri, ref.root_cid),
        )

    def listed(self, uris: list[str]) -> set[str]:
        rows = self.conn.execute(
            'SELECT record_uri FROM plyr_moderation.herald_listed WHERE record_uri = ANY(%s)', (uris,)
        ).fetchall()
        return {r[0] for r in rows}

    def mark_listed(self, uris: list[str], day: str) -> None:
        with self.conn.cursor() as cur:
            cur.executemany(
                'INSERT INTO plyr_moderation.herald_listed (record_uri, day) VALUES (%s, %s) ON CONFLICT DO NOTHING',
                [(uri, day) for uri in uris],
            )

    def digest_posted(self, day: str) -> bool:
        return self.latest_post('digest', day) is not None

    def queue_replies(self, day: str, replies: list[list[Segment]]) -> None:
        with self.conn.cursor() as cur:
            cur.executemany(
                'INSERT INTO plyr_moderation.herald_digest_replies (day, position, segments) VALUES (%s, %s, %s)',
                [(day, i, Jsonb([[s.text, s.link] for s in reply])) for i, reply in enumerate(replies)],
            )

    def reply_posted(self, day: str, position: int) -> None:
        self.conn.execute(
            'UPDATE plyr_moderation.herald_digest_replies SET posted_at = clock_timestamp() '
            'WHERE day = %s AND position = %s',
            (day, position),
        )

    def unposted_replies(self) -> list[tuple[str, int, list[Segment]]]:
        """Replies a failed run left behind, oldest digest first."""
        rows = self.conn.execute(
            'SELECT day, position, segments FROM plyr_moderation.herald_digest_replies '
            'WHERE posted_at IS NULL ORDER BY day, position'
        ).fetchall()
        return [(day, position, [Segment(text, link) for text, link in segments]) for day, position, segments in rows]
