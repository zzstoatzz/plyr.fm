"""The herald's state in next's database (migration 0066)."""

from dataclasses import dataclass

import psycopg

from .decisions import ANNOUNCED, FOLLOW_UPS, Event

CURSOR = 'decisions'
BATCH = 50


@dataclass(frozen=True)
class Ref:
    uri: str
    cid: str
    root_uri: str
    root_cid: str


class Store:
    def __init__(self, conn: psycopg.Connection, dry_run: bool = False) -> None:
        self.conn = conn
        self.dry_run = dry_run

    def commit(self) -> None:
        """A dry run writes nothing: each step is rolled back instead."""
        if self.dry_run:
            self.conn.rollback()
        else:
            self.conn.commit()

    def cursor(self) -> int:
        """Where decision posts have got to. A first run starts at the newest
        entry: earlier decisions were prod's to announce, or nobody's."""
        row = self.conn.execute(
            'SELECT event_id FROM plyr_moderation.herald_cursor WHERE name = %s', (CURSOR,)
        ).fetchone()
        if row:
            return int(row[0])
        head = self.conn.execute('SELECT coalesce(max(id), 0) FROM plyr_moderation.events').fetchone()
        self.advance(int(head[0]))
        self.commit()
        return int(head[0])

    def advance(self, event_id: int) -> None:
        self.conn.execute(
            'INSERT INTO plyr_moderation.herald_cursor (name, event_id) VALUES (%s, %s) '
            'ON CONFLICT (name) DO UPDATE SET event_id = excluded.event_id, updated_at = clock_timestamp()',
            (CURSOR, event_id),
        )

    def events_after(self, event_id: int) -> list[Event]:
        rows = self.conn.execute(
            'SELECT id, subject_uri, action, reason, label_value FROM plyr_moderation.events '
            'WHERE id > %s AND action = ANY(%s) ORDER BY id LIMIT %s',
            (event_id, sorted(ANNOUNCED | FOLLOW_UPS), BATCH),
        ).fetchall()
        return [Event(id=r[0], subject_uri=r[1], action=r[2], reason=r[3], label_value=r[4]) for r in rows]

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
