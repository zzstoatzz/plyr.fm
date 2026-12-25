"""The jobs against Postgres, with a fake poster and appview. Needs TEST_DATABASE_URL."""

import os
from datetime import UTC, datetime
from pathlib import Path
from typing import Any
from zoneinfo import ZoneInfo

import psycopg
import pytest
from test_digest import track

from plyr_herald import main
from plyr_herald.store import CHECK_DIDS, Ref, Store
from plyr_herald.text import plain

MIGRATIONS = Path(__file__).parents[3] / 'services' / 'api' / 'migrations'
URL = os.environ.get('TEST_DATABASE_URL')
pytestmark = pytest.mark.skipif(not URL, reason='TEST_DATABASE_URL not set')
SITE = 'https://next.plyr.fm'
TRACK = 'at://did:plc:ncwcsl2uejt5ci5qgn7spgis/fm.plyr.track/3n3d7a7walp22'
CHICAGO = ZoneInfo('America/Chicago')

# the slice of next's schema the herald reads; its own tables come from the real migration
SCHEMA = """
DROP SCHEMA IF EXISTS plyr_moderation CASCADE;
DROP SCHEMA IF EXISTS plyr_index CASCADE;
CREATE SCHEMA plyr_moderation;
CREATE SCHEMA plyr_index;
CREATE TABLE plyr_moderation.events (
    id BIGSERIAL PRIMARY KEY, subject_uri TEXT NOT NULL, action TEXT NOT NULL, actor TEXT NOT NULL DEFAULT 'did:plc:op',
    reason_type TEXT, reason TEXT, label_value TEXT, created_at TIMESTAMPTZ NOT NULL DEFAULT now());
CREATE TABLE plyr_index.list_records (record_uri TEXT PRIMARY KEY, list_type TEXT, name TEXT, owner_did TEXT,
    deleted BOOLEAN NOT NULL DEFAULT false);
CREATE TABLE plyr_index.track_records (record_uri TEXT PRIMARY KEY, title TEXT, owner_did TEXT, deleted BOOLEAN NOT NULL DEFAULT false,
    artist_name TEXT, record_json JSON);
CREATE TABLE plyr_index.track_policies (record_uri TEXT PRIMARY KEY, visibility TEXT);
CREATE TABLE plyr_index.actor_identities (did TEXT PRIMARY KEY, display_name TEXT NOT NULL);
CREATE TABLE plyr_moderation.rule_verdicts (subject_uri TEXT NOT NULL, opening_id BIGINT NOT NULL, rule TEXT NOT NULL,
    note TEXT NOT NULL, PRIMARY KEY (subject_uri, opening_id));
"""


class FakePoster:
    def __init__(self) -> None:
        self.posts: list[tuple[str, Ref | None, bool]] = []
        self.fail_after: int | None = None

    def post(self, segments, reply_to=None, image=None) -> Ref:
        if self.fail_after is not None and len(self.posts) >= self.fail_after:
            raise RuntimeError('pds down')
        n = len(self.posts) + 1
        uri = f'at://did:plc:xnk7t5cvnnvzkmbf7wpss527/app.bsky.feed.post/p{n}'
        self.posts.append((plain(segments), reply_to, image is not None))
        return Ref(uri, f'c{n}', reply_to.root_uri if reply_to else uri, reply_to.root_cid if reply_to else f'c{n}')


class FakeAppview:
    def __init__(self, tracks: list[dict[str, Any]]) -> None:
        self.tracks = tracks

    def newest(self, method: str, since: datetime, pages: int = 10, **params: Any) -> list[dict[str, Any]]:
        return self.tracks if method == 'listTracks' else []


@pytest.fixture()
def store():
    with psycopg.connect(URL) as conn:
        conn.execute(SCHEMA)
        for name in ('0066_add_herald_posts.sql', '0076_count_uploads_once.sql'):
            conn.execute((MIGRATIONS / name).read_text())
        conn.commit()
        yield Store(conn, settle_seconds=0)


def log(store: Store, action: str, subject: str = TRACK, **fields: Any) -> None:
    store.conn.execute(
        'INSERT INTO plyr_moderation.events (subject_uri, action, reason, label_value, actor) VALUES (%s, %s, %s, %s, %s)',
        (subject, action, fields.get('reason'), fields.get('label_value'), fields.get('actor', 'did:plc:op')),
    )
    store.conn.commit()


def test_an_entry_waits_until_nothing_earlier_can_still_commit(store):
    store.cursor()
    store.settle_seconds = 30
    log(store, 'override_exclude')
    log(store, 'reported')
    assert store.events_after(0) == [] and store.queue_entries_after(0) == []
    store.conn.execute("UPDATE plyr_moderation.events SET created_at = created_at - interval '31 seconds'")
    assert len(store.events_after(0)) == 1 and len(store.queue_entries_after(0)) == 1


def test_first_run_starts_at_the_newest_entry(store):
    log(store, 'label_applied', label_value='copyright-violation')
    poster = FakePoster()
    assert main.publish_decisions(store, poster, SITE) == 0
    log(store, 'label_applied', label_value='sexual')
    assert main.publish_decisions(store, poster, SITE) == 1


def test_history_of_a_subject_is_one_thread_and_flags_stay_private(store):
    main.publish_decisions(store, FakePoster(), SITE)
    log(store, 'reported')
    log(store, 'flagged_by_scan')
    log(store, 'override_allow')  # nothing public about this track yet
    log(store, 'label_applied', label_value='copyright-violation', reason='full commercial recording')
    log(store, 'label_negated', label_value='copyright-violation', reason='uploader holds the rights')
    log(store, 'override_allow')
    log(store, 'override_clear')
    poster = FakePoster()
    assert main.publish_decisions(store, poster, SITE) == 4
    (first, none, _), (second, parent, _), (third, grandparent, _), (fourth, _, _) = poster.posts
    assert first.startswith('labeled a track: copyright-violation') and none is None
    assert second.startswith('withdrew the copyright-violation label') and parent.uri.endswith('/p1')
    assert third.startswith('cleared this track') and grandparent.uri.endswith('/p2')
    # a clear after an allow never claims the track is back
    assert fourth.startswith('withdrew the clearance of this track')
    assert grandparent.root_uri.endswith('/p1')
    assert main.publish_decisions(store, poster, SITE) == 0


def test_a_failed_post_stops_the_run_and_is_retried(store):
    main.publish_decisions(store, FakePoster(), SITE)
    log(store, 'label_applied', label_value='sexual')
    log(store, 'label_applied', subject='did:plc:ncwcsl2uejt5ci5qgn7spgis', label_value='ai')
    poster = FakePoster()
    poster.fail_after = 1
    with pytest.raises(RuntimeError):
        main.publish_decisions(store, poster, SITE)
    poster.fail_after = None
    assert main.publish_decisions(store, poster, SITE) == 1
    assert [p[0].split('\n')[0] for p in poster.posts] == ['labeled a track: sexual', 'labeled an account: ai']


def test_digest_posts_once_a_day_after_the_hour_and_lists_a_track_once(store):
    tracks = [
        track('b', 'track 1', 'a hangry mouse', created='2026-11-23T15:00:00Z'),
        track('a', 'Round One', 'akai', created='2026-11-23T10:30:00Z'),
    ]
    appview, poster = FakeAppview(tracks), FakePoster()
    before = datetime(2026, 11, 23, 23, 30, tzinfo=UTC)  # 5:30pm in chicago
    assert not main.publish_digest(store, poster, appview, SITE, before, CHICAGO, 18)
    after = datetime(2026, 11, 24, 0, 5, tzinfo=UTC)  # 6:05pm
    assert main.publish_digest(store, poster, appview, SITE, after, CHICAGO, 18)
    assert not main.publish_digest(store, poster, appview, SITE, after, CHICAGO, 18)
    (root, _, picture), (listing, parent, _) = poster.posts
    assert root == 'new on plyr.fm today: 2 tracks from akai and a hangry mouse' and picture
    assert listing.index('Round One') < listing.index('track 1') and parent.uri.endswith('/p1')

    # the next evening, the same tracks are not listed again, so there's no post
    next_day = datetime(2026, 11, 25, 0, 5, tzinfo=UTC)
    assert not main.publish_digest(store, poster, appview, SITE, next_day, CHICAGO, 18)
    assert len(poster.posts) == 2


def test_a_digest_reply_that_fails_is_posted_by_the_next_run(store):
    tracks = [track('a', 'Round One', 'akai', created='2026-11-23T10:30:00Z')]
    appview, poster = FakeAppview(tracks), FakePoster()
    after = datetime(2026, 11, 24, 0, 5, tzinfo=UTC)
    poster.fail_after = 1  # the root goes out, its reply does not
    with pytest.raises(RuntimeError):
        main.publish_digest(store, poster, appview, SITE, after, CHICAGO, 18)
    poster.fail_after = None
    later = datetime(2026, 11, 24, 0, 15, tzinfo=UTC)
    assert not main.publish_digest(store, poster, appview, SITE, later, CHICAGO, 18)
    _, (listing, parent, _) = poster.posts
    assert 'Round One' in listing and parent.uri.endswith('/p1')
    assert not main.publish_digest(store, poster, appview, SITE, later, CHICAGO, 18)
    assert len(poster.posts) == 2


class FakeMessenger:
    def __init__(self, fail: bool = False) -> None:
        self.sent: list[tuple[str, str]] = []
        self.fail = fail

    def message(self, recipient_did: str, segments: list) -> None:
        if self.fail:
            raise RuntimeError('chat down')
        self.sent.append((recipient_did, plain(segments)))


def test_queue_tells_each_moderator_once_per_run(store):
    log(store, 'reported')
    messenger = FakeMessenger()
    # the first run starts at the newest entry, like the decisions cursor
    assert main.notify_queue(store, messenger, SITE, ['did:plc:a', 'did:plc:b']) == 0
    store.conn.execute(
        "INSERT INTO plyr_index.track_records VALUES (%s, 'Snow Globe', 'did:plc:artist', false, 'Euro City (Band)')",
        (TRACK,),
    )
    store.conn.execute(
        "INSERT INTO plyr_index.actor_identities VALUES ('did:plc:artist', 'Euro City'), ('did:plc:op', 'nate')"
    )
    log(store, 'acknowledged')
    log(store, 'reported', reason='not their song')
    log(store, 'flagged_by_scan')
    log(store, 'label_applied', label_value='sexual')
    assert main.notify_queue(store, messenger, SITE, ['did:plc:a', 'did:plc:b']) == 2
    assert [did for did, _ in messenger.sent] == ['did:plc:a', 'did:plc:b']
    text = messenger.sent[0][1]
    # one track, named by the report over the scan flag
    assert text.startswith('nate reported a track: Snow Globe by Euro City (Band)')
    assert '"not their song"' in text
    assert main.notify_queue(store, messenger, SITE, ['did:plc:a']) == 0
    assert len(messenger.sent) == 2


def test_queue_keeps_its_place_when_a_message_fails(store):
    main.notify_queue(store, FakeMessenger(), SITE, ['did:plc:a'])
    log(store, 'flagged_by_rule')
    with pytest.raises(RuntimeError):
        main.notify_queue(store, FakeMessenger(fail=True), SITE, ['did:plc:a'])
    retry = FakeMessenger()
    assert main.notify_queue(store, retry, SITE, ['did:plc:a']) == 1
    assert retry.sent[0][1].startswith('please check a track')


def test_queue_says_nothing_about_what_the_rules_already_closed(store):
    main.notify_queue(store, FakeMessenger(), SITE, ['did:plc:a'])
    log(store, 'flagged_by_scan')
    log(store, 'acknowledged')
    messenger = FakeMessenger()
    assert main.notify_queue(store, messenger, SITE, ['did:plc:a']) == 0
    assert messenger.sent == []
    # its place moved on, so a later entry is told on its own
    log(store, 'reported', subject='did:plc:someone')
    assert main.notify_queue(store, messenger, SITE, ['did:plc:a']) == 1


def test_once_a_day_the_moderators_hear_what_the_rules_closed(store):
    morning = datetime(2026, 12, 8, 15, 30, tzinfo=UTC)  # 9:30 in chicago
    early = datetime(2026, 12, 8, 13, 0, tzinfo=UTC)
    messenger = FakeMessenger()
    # the first run starts at the newest entry
    assert not main.tell_rules_daily(store, messenger, SITE, ['did:plc:a'], early, CHICAGO, 9)
    for n in range(3):
        log(store, 'flagged_by_scan', subject=f'at://did:plc:x/fm.plyr.track/m{n}')
        log(store, 'acknowledged', subject=f'at://did:plc:x/fm.plyr.track/m{n}', actor='rule:mix')
    log(store, 'flagged_by_scan', subject='at://did:plc:x/fm.plyr.track/own')
    log(store, 'acknowledged', subject='at://did:plc:x/fm.plyr.track/own', actor='rule:own_work')
    log(store, 'reported')
    # not before the hour
    assert not main.tell_rules_daily(store, messenger, SITE, ['did:plc:a'], early, CHICAGO, 9)
    assert main.tell_rules_daily(store, messenger, SITE, ['did:plc:a'], morning, CHICAGO, 9)
    assert messenger.sent == [
        (
            'did:plc:a',
            (
                '1 flagged item needs your review: open the queue\n\n'
                '4 others were checked and closed automatically since yesterday:\n'
                '· 3 were mixes that play short parts of other recordings\n'
                "· 1 matched the uploader's own recording\n"
                'see what was closed'
            ),
        )
    ]
    # once a day, and each closing told once
    assert not main.tell_rules_daily(store, messenger, SITE, ['did:plc:a'], morning, CHICAGO, 9)
    tomorrow = datetime(2026, 12, 9, 15, 30, tzinfo=UTC)
    assert not main.tell_rules_daily(store, messenger, SITE, ['did:plc:a'], tomorrow, CHICAGO, 9)
    assert len(messenger.sent) == 1


def upload(
    store: Store, n: int, title: str, owner: str = 'did:plc:artist', counted: bool = True, record: str = '{}'
) -> None:
    uri = f'at://{owner}/fm.plyr.track/u{n}'
    store.conn.execute(
        'INSERT INTO plyr_index.track_records (record_uri, title, owner_did, artist_name, record_json) '
        "VALUES (%s, %s, %s, 'Euro City', %s)",
        (uri, title, owner, record),
    )
    store.conn.execute(
        'INSERT INTO plyr_moderation.uploads VALUES (%s, %s, (extract(epoch FROM clock_timestamp()) * 1000000)::bigint, %s)',
        (uri, owner, counted),
    )
    store.conn.commit()


def test_uploads_are_told_once_and_never_the_ones_before_the_first_run(store):
    upload(store, 0, 'before')
    messenger = FakeMessenger()
    assert main.notify_uploads(store, messenger, SITE, ['did:plc:a']) == 0
    upload(store, 1, 'first')
    upload(store, 2, 'second')
    upload(store, 3, 'reindexed', counted=False)
    upload(store, 4, 'a live check', owner=CHECK_DIDS[0])
    upload(store, 5, 'unlisted', record='{"visibility": "unlisted"}')
    with pytest.raises(RuntimeError):
        main.notify_uploads(store, FakeMessenger(fail=True), SITE, ['did:plc:a'])
    assert main.notify_uploads(store, messenger, SITE, ['did:plc:a', 'did:plc:b']) == 2
    text = '2 new tracks\n· first by Euro City\n· second by Euro City'
    assert messenger.sent == [('did:plc:a', text), ('did:plc:b', text)]
    assert main.notify_uploads(store, messenger, SITE, ['did:plc:a']) == 0
