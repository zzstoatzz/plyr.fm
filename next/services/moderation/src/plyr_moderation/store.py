"""The rules runner's reads and writes in next's database.

It reads the moderation log the way the api derives the queue (a subject is
waiting when its newest opening entry has no closing entry after it), writes
one verdict per review (`plyr_moderation.rule_verdicts`, migration 0075) and
records decisions through `plyr_moderation.record_entry()`, the api's own
write path, so a rule's decision lands exactly as a person's would.
"""

from dataclasses import dataclass

import psycopg

from .evidence import recordings
from .rules import Item, Opening, Verdict
from .triage import Context, Precedent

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


# what the recording check heard on the uploader's other tracks whose latest
# decision was a person allowing them
_ALLOWED_HEARD = """
WITH latest AS (
  SELECT DISTINCT ON (subject_uri) subject_uri, id, action, actor FROM plyr_moderation.events
  WHERE subject_uri LIKE %(prefix)s AND subject_uri <> %(s)s
    AND action IN ('acknowledged', 'override_allow', 'override_exclude', 'override_clear', 'reopened')
  ORDER BY subject_uri, id DESC
)
SELECT f.reason FROM plyr_moderation.events f JOIN latest l USING (subject_uri)
WHERE l.action = 'override_allow' AND l.actor NOT LIKE 'rule:%%'
  AND f.action = 'flagged_by_scan' AND f.actor = 'scan:audd'
  -- only the review the person allowed: flags after it are nobody's decision yet
  AND f.id < l.id
  AND f.id > coalesce((SELECT max(p.id) FROM plyr_moderation.events p WHERE p.subject_uri = l.subject_uri
    AND p.id < l.id AND p.action IN ('acknowledged', 'override_allow', 'override_exclude')), 0)
"""

_LABELLED_AI = """
SELECT EXISTS (
  SELECT 1 FROM plyr_index.account_label_policies
  WHERE owner_did = %s AND operator_labels ? 'ai'
    AND (expires_at_us IS NULL OR expires_at_us > (extract(epoch FROM clock_timestamp()) * 1000000)::bigint)
)
"""


_TRACKS = """
SELECT title, artist_name FROM plyr_index.track_records
WHERE owner_did = %s AND NOT deleted ORDER BY title LIMIT 60
"""

# decisions people made (newest first) on the uploader's other items, on
# items flagged for the same artists, and lately anywhere, with what each
# review was about; a person undoing a triage decision counts too
# the uploader's other items still waiting, with why each is open: a volume
# flag on an account reads differently once its tracks' scan matches are beside it
_SIBLINGS = """
WITH closed AS (
  SELECT subject_uri, max(id) AS id FROM plyr_moderation.events
  WHERE action = ANY(%(closing)s) AND (subject_uri = %(owner)s OR subject_uri LIKE %(prefix)s)
  GROUP BY subject_uri
)
SELECT coalesce(t.title, e.subject_uri), string_agg(coalesce(e.reason, e.reason_type, e.action), '; ' ORDER BY e.id)
FROM plyr_moderation.events e
LEFT JOIN closed c ON c.subject_uri = e.subject_uri
LEFT JOIN plyr_index.track_records t ON t.record_uri = e.subject_uri
WHERE (e.subject_uri = %(owner)s OR e.subject_uri LIKE %(prefix)s) AND e.subject_uri <> %(s)s
  AND e.action = ANY(%(opening)s) AND e.id > coalesce(c.id, 0)
GROUP BY e.subject_uri, t.title ORDER BY min(e.id) LIMIT 20
"""

_PRECEDENTS = """
SELECT coalesce(t.title, l.name, a.display_name, d.subject_uri), coalesce(t.artist_name, oi.display_name, ''),
  (SELECT string_agg(coalesce(o.reason, o.reason_type, o.action), ' | ' ORDER BY o.id) FROM plyr_moderation.events o
   WHERE o.subject_uri = d.subject_uri AND o.id < d.id AND o.action = ANY(%(opening)s)
     AND o.id > coalesce((SELECT max(p.id) FROM plyr_moderation.events p WHERE p.subject_uri = d.subject_uri
       AND p.id < d.id AND p.action = ANY(%(closing)s)), 0)),
  d.action,
  CASE WHEN d.action IN ('override_clear', 'reopened') AND (
    SELECT r.actor FROM plyr_moderation.events r WHERE r.subject_uri = d.subject_uri AND r.id < d.id
      AND r.action = ANY(%(closing)s) ORDER BY r.id DESC LIMIT 1) = 'rule:triage'
    THEN 'a person, undoing your earlier answer,' ELSE 'a person' END,
  d.reason
FROM plyr_moderation.events d
LEFT JOIN plyr_index.track_records t ON t.record_uri = d.subject_uri
LEFT JOIN plyr_index.list_records l ON l.record_uri = d.subject_uri
LEFT JOIN plyr_index.actor_identities a ON a.did = d.subject_uri
LEFT JOIN plyr_index.actor_identities oi ON oi.did = t.owner_did
WHERE d.action IN ('acknowledged', 'override_allow', 'override_exclude', 'override_clear', 'reopened')
  AND d.actor NOT LIKE 'rule:%%' AND d.actor NOT LIKE 'scan:%%' AND d.subject_uri <> %(s)s
  AND (d.subject_uri LIKE %(prefix)s OR d.subject_uri = %(owner)s
       OR EXISTS (SELECT 1 FROM plyr_moderation.events f WHERE f.subject_uri = d.subject_uri
                  AND f.action = 'flagged_by_scan' AND f.reason ILIKE ANY(%(artists)s))
       OR d.id > (SELECT coalesce(max(id), 0) - 400 FROM plyr_moderation.events))
ORDER BY (d.subject_uri LIKE %(prefix)s OR d.subject_uri = %(owner)s) DESC, d.id DESC
LIMIT 30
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
        cleared = frozenset(
            h.artist.casefold()
            for (reason,) in self.conn.execute(_ALLOWED_HEARD, {'prefix': f'at://{owner}/%', 's': subject}).fetchall()
            for h in recordings(reason)
        )
        labelled = kind_of(subject) == 'account' and self.conn.execute(_LABELLED_AI, (owner,)).fetchone()[0]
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
            cleared_artists=cleared,
            labelled_ai=bool(labelled),
        )

    def context(self, item: Item) -> Context:
        """What triage reads beside an item: the uploader's tracks and precedents."""
        owner = owner_of(item.subject)
        tracks = [(title or '-', artist) for title, artist in self.conn.execute(_TRACKS, (owner,)).fetchall()]
        siblings = self.conn.execute(
            _SIBLINGS,
            {
                'opening': list(OPENING),
                'closing': list(CLOSING),
                's': item.subject,
                'prefix': f'at://{owner}/%',
                'owner': owner,
            },
        ).fetchall()
        artists = sorted({h.artist for h in item.heard})
        rows = self.conn.execute(
            _PRECEDENTS,
            {
                'opening': list(OPENING),
                'closing': list(CLOSING),
                's': item.subject,
                'prefix': f'at://{owner}/%',
                'owner': owner,
                'artists': [f'%{a.replace("%", "").replace("_", "")} - %' for a in artists] or ['-'],
            },
        ).fetchall()
        self.conn.rollback()
        return Context(
            tracks=tracks,
            waiting=[(str(title), why or '-') for title, why in siblings],
            precedents=[
                Precedent(title=str(t), owner=o or '-', found=f or '-', action=a, by=b, note=(n or None))
                for t, o, f, a, b, n in rows
            ],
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
