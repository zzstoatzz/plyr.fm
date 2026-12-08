"""The rules runner's reads and writes in next's database.

It reads the moderation log the way the api derives the queue (a subject is
waiting when its newest opening entry has no closing entry after it), writes
one verdict per review (`plyr_moderation.rule_verdicts`, migration 0075) and
records decisions through `plyr_moderation.record_entry()`, the api's own
write path, so a rule's decision lands exactly as a person's would.
"""

from dataclasses import dataclass

import psycopg

from .rules import Item, Opening, Verdict

OPENING = ('reported', 'flagged_by_scan', 'flagged_by_rule', 'reopened')
CLOSING = ('acknowledged', 'override_allow', 'override_exclude')

# subjects waiting for review whose newest review has no verdict yet
# every review still waiting, with what the rules last said about it (if anything)
_WAITING = """
WITH closed AS (
  SELECT subject_uri, max(id) AS id FROM plyr_moderation.events
  WHERE action = ANY(%(closing)s) GROUP BY subject_uri
), waiting AS (
  SELECT e.subject_uri, max(e.id) AS newest, min(e.id) AS first
  FROM plyr_moderation.events e LEFT JOIN closed c ON c.subject_uri = e.subject_uri
  WHERE e.action = ANY(%(opening)s) AND e.id > coalesce(c.id, 0)
  GROUP BY e.subject_uri
)
SELECT w.subject_uri, w.first, w.newest, v.rule, v.verdict, v.mode, v.note FROM waiting w
LEFT JOIN plyr_moderation.rule_verdicts v ON v.subject_uri = w.subject_uri AND v.opening_id = w.newest
ORDER BY w.newest LIMIT %(limit)s
"""

_OPENINGS = """
SELECT id, action, actor, reason_type, reason FROM plyr_moderation.events
WHERE subject_uri = %s AND id >= %s AND id <= %s AND action = ANY(%s) ORDER BY id
"""

_DESCRIBE = """
SELECT
  CASE WHEN %(s)s LIKE 'did:%%' THEN true
       ELSE EXISTS (SELECT 1 FROM plyr_index.track_records WHERE record_uri = %(s)s AND NOT deleted)
         OR EXISTS (SELECT 1 FROM plyr_index.list_records WHERE record_uri = %(s)s AND NOT deleted)
         OR EXISTS (SELECT 1 FROM plyr_index.comment_records WHERE record_uri = %(s)s AND NOT deleted) END,
  t.title, t.artist_name, oi.handle, oi.display_name,
  coalesce(m.duration_seconds, t.duration_seconds)
FROM (SELECT 1) one
LEFT JOIN plyr_index.track_records t ON t.record_uri = %(s)s
LEFT JOIN plyr_index.track_measured_durations m ON m.record_uri = %(s)s
LEFT JOIN plyr_index.actor_identities oi ON oi.did = %(owner)s
"""

# reasons of earlier reports on this subject whose review a person (not a rule) closed
_DECIDED = """
SELECT DISTINCT r.reason_type FROM plyr_moderation.events r
WHERE r.subject_uri = %(s)s AND r.action = 'reported' AND r.id < %(first)s AND r.reason_type IS NOT NULL
  AND (SELECT c.actor FROM plyr_moderation.events c
       WHERE c.subject_uri = r.subject_uri AND c.id > r.id AND c.action = ANY(%(closing)s)
       ORDER BY c.id LIMIT 1) NOT LIKE 'rule:%%'
"""

_OWNER_ALLOWED = """
SELECT EXISTS (
  SELECT 1 FROM plyr_moderation.events
  WHERE action = 'override_allow' AND actor NOT LIKE 'rule:%%' AND subject_uri LIKE %s
)
"""


def kind_of(subject: str) -> str:
    if subject.startswith('did:'):
        return 'account'
    parts = subject.split('/')
    collection = parts[3] if len(parts) > 3 else ''
    for suffix, kind in (('.track', 'track'), ('.list', 'list'), ('.comment', 'comment')):
        if collection.endswith(suffix):
            return kind
    return 'other'


def owner_of(subject: str) -> str:
    return subject if subject.startswith('did:') else subject.split('/')[2]


@dataclass(frozen=True)
class Pending:
    subject: str
    first: int
    newest: int
    # what the rules said last time, while the item is still waiting
    said: Verdict | None = None


class Store:
    def __init__(self, conn: psycopg.Connection, dry_run: bool = False) -> None:
        self.conn = conn
        self.dry_run = dry_run

    def waiting(self, limit: int = 1000) -> list[Pending]:
        rows = self.conn.execute(
            _WAITING, {'opening': list(OPENING), 'closing': list(CLOSING), 'limit': limit}
        ).fetchall()
        self.conn.rollback()
        return [
            Pending(subject, first, newest, Verdict(rule, action, mode, note) if rule else None)
            for subject, first, newest, rule, action, mode, note in rows
        ]

    def item(self, pending: Pending) -> Item:
        subject = pending.subject
        owner = owner_of(subject)
        openings = [
            Opening(*row)
            for row in self.conn.execute(_OPENINGS, (subject, pending.first, pending.newest, list(OPENING))).fetchall()
        ]
        present, title, artist, handle, name, duration = self.conn.execute(
            _DESCRIBE, {'s': subject, 'owner': owner}
        ).fetchone()
        decided = self.conn.execute(
            _DECIDED, {'s': subject, 'first': pending.first, 'closing': list(CLOSING)}
        ).fetchall()
        allowed = self.conn.execute(_OWNER_ALLOWED, (f'at://{owner}/%',)).fetchone()[0]
        self.conn.rollback()
        return Item(
            subject=subject,
            openings=openings,
            kind=kind_of(subject),
            present=bool(present),
            title=title,
            artist_name=artist,
            owner_handle=handle,
            owner_name=name,
            duration=int(duration) if duration else None,
            decided_reasons=frozenset(r[0] for r in decided),
            owner_allowed=bool(allowed),
        )

    def settle(self, pending: Pending, verdict: Verdict) -> int | None:
        """Records the verdict, and the rule's decision when it is on, in one
        transaction; skipped if the review moved on since it was read (a
        person decided, or something new came in). Returns the decision's id."""
        subject = pending.subject
        with self.conn.transaction():
            self.conn.execute("SELECT pg_advisory_xact_lock(hashtext('moderation-subject:' || %s))", (subject,))
            latest = self.conn.execute(
                'SELECT max(id) FILTER (WHERE action = ANY(%s)), max(id) FILTER (WHERE action = ANY(%s)) '
                'FROM plyr_moderation.events WHERE subject_uri = %s',
                (list(OPENING), list(CLOSING), subject),
            ).fetchone()
            if latest[0] != pending.newest or (latest[1] or 0) > pending.newest:
                return None
            event_id = None
            if verdict.mode == 'on' and verdict.action != 'hand_off':
                event_id = self.conn.execute(
                    'SELECT plyr_moderation.record_entry(%s, %s, %s, %s, NULL, NULL)',
                    (subject, verdict.action, f'rule:{verdict.rule}', verdict.note),
                ).fetchone()[0]
            self.conn.execute(
                'INSERT INTO plyr_moderation.rule_verdicts (subject_uri, opening_id, rule, verdict, mode, note, event_id) '
                'VALUES (%s, %s, %s, %s, %s, %s, %s) ON CONFLICT (subject_uri, opening_id) DO UPDATE SET '
                'rule = EXCLUDED.rule, verdict = EXCLUDED.verdict, mode = EXCLUDED.mode, note = EXCLUDED.note, '
                'event_id = EXCLUDED.event_id, created_at = now() WHERE rule_verdicts.event_id IS NULL',
                (subject, pending.newest, verdict.rule, verdict.action, verdict.mode, verdict.note, event_id),
            )
            if self.dry_run:
                raise psycopg.Rollback()
        return event_id
