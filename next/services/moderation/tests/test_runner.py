"""The runner against Postgres with next's real moderation migrations. Needs TEST_DATABASE_URL."""

import os
from pathlib import Path

import psycopg
import pytest

from plyr_moderation import rules
from plyr_moderation.runner import run
from plyr_moderation.store import Pending, Store

MIGRATIONS = Path(__file__).parents[3] / 'backend' / 'migrations'
URL = os.environ.get('TEST_DATABASE_URL')
pytestmark = pytest.mark.skipif(not URL, reason='TEST_DATABASE_URL not set')

# the slice of next's index the runner reads; the moderation schema is the real one
SCHEMA = """
DROP SCHEMA IF EXISTS plyr_moderation CASCADE;
DROP SCHEMA IF EXISTS plyr_index CASCADE;
CREATE SCHEMA plyr_index;
CREATE TABLE plyr_index.track_records (record_uri text PRIMARY KEY, owner_did text, title text,
  deleted boolean NOT NULL DEFAULT false, image_url text, artist_name text, duration_seconds bigint);
CREATE TABLE plyr_index.track_measured_durations (record_uri text PRIMARY KEY, duration_seconds bigint);
CREATE TABLE plyr_index.track_policies (record_uri text PRIMARY KEY, visibility text,
  operator_labels jsonb NOT NULL DEFAULT '[]', moderation_decision text, moderation_write_source text,
  moderation_observed_at_us bigint);
CREATE TABLE plyr_index.list_records (record_uri text PRIMARY KEY, owner_did text, name text,
  deleted boolean NOT NULL DEFAULT false, list_type text);
CREATE TABLE plyr_index.list_policies (record_uri text PRIMARY KEY, moderation_decision text NOT NULL,
  moderation_write_source text NOT NULL, moderation_observed_at_us bigint NOT NULL);
CREATE TABLE plyr_index.comment_records (record_uri text PRIMARY KEY, deleted boolean NOT NULL DEFAULT false);
CREATE TABLE plyr_index.actor_identities (did text PRIMARY KEY, handle text, display_name text, avatar_url text);
CREATE TABLE plyr_index.account_label_policies (owner_did text PRIMARY KEY, operator_labels jsonb NOT NULL,
  observed_at_us bigint NOT NULL, expires_at_us bigint);
"""

OWN = 'at://did:plc:bouly/fm.plyr.track/own'
COPY = 'at://did:plc:kualta/fm.plyr.track/copy'
MIX = 'at://did:plc:addline/fm.plyr.track/mix'
PART = 'at://did:plc:ibloud/fm.plyr.track/part'
GONE = 'at://did:plc:gone/fm.plyr.track/gone'


@pytest.fixture()
def conn():
    with psycopg.connect(URL) as conn:
        conn.execute(SCHEMA)
        for name in (
            '0048_add_moderation_log.sql',
            '0049_add_moderation_labels.sql',
            '0075_add_moderation_agents_and_rules.sql',
        ):
            conn.execute((MIGRATIONS / name).read_text())
        conn.execute(
            'INSERT INTO plyr_index.track_records (record_uri, owner_did, title, artist_name, duration_seconds, deleted) VALUES '
            "(%s,'did:plc:bouly','Ihr Hirten Erwacht','Mouton Rayé',108,false),"
            "(%s,'did:plc:kualta','rises the moon','kualta',170,false),"
            "(%s,'did:plc:addline','Lo-Fi Beats mix','AddLine',3600,false),"
            "(%s,'did:plc:ibloud','50 Ways','I. B. Loud',200,false),"
            "(%s,'did:plc:gone','gone','gone',100,true)",
            (OWN, COPY, MIX, PART, GONE),
        )
        conn.commit()
        yield conn


def flag(conn, subject: str, reason: str) -> int:
    row = conn.execute(
        "INSERT INTO plyr_moderation.events (subject_uri, action, actor, reason) VALUES (%s,'flagged_by_scan','scan:audd',%s) RETURNING id",
        (subject, reason),
    ).fetchone()
    conn.commit()
    return row[0]


def events(conn, subject: str) -> list[tuple]:
    return conn.execute(
        'SELECT action, actor, reason FROM plyr_moderation.events WHERE subject_uri = %s ORDER BY id', (subject,)
    ).fetchall()


def verdict(conn, subject: str) -> tuple:
    return conn.execute(
        'SELECT rule, verdict, mode, event_id IS NOT NULL FROM plyr_moderation.rule_verdicts WHERE subject_uri = %s '
        'ORDER BY opening_id DESC LIMIT 1',
        (subject,),
    ).fetchone()


def seed(conn):
    flag(conn, OWN, 'Mouton Rayé - Ihr Hirten, erwacht ! (0:00-1:48)')
    flag(conn, COPY, 'liana flores - rises the moon (0:00-2:48)')
    flag(conn, MIX, 'Mr. Moods - Romantic Ride (30:48-35:24)\nOtaam - Vivid Memories (3:00-5:12)')
    flag(conn, PART, 'Kid Cudi - 50 Ways To Make A Record (0:24-1:48)')
    flag(conn, GONE, 'Someone - Something (0:00-1:40)')


def test_each_review_gets_one_verdict_and_only_rules_that_are_on_decide(conn):
    seed(conn)
    tally = run(Store(conn), rules.load())
    assert tally == {'own_work:on': 1, 'gone:on': 1, 'full_copy:dry_run': 1, 'mix:on': 1, 'handed_off': 1}
    assert events(conn, OWN)[-1] == ('acknowledged', 'rule:own_work', "the recording it matched is the uploader's own")
    assert verdict(conn, OWN) == ('own_work', 'acknowledged', 'on', True)
    assert events(conn, GONE)[-1][1] == 'rule:gone'
    # dry runs and hand-offs leave the item waiting
    assert [e[0] for e in events(conn, COPY)] == ['flagged_by_scan']
    assert verdict(conn, COPY) == ('full_copy', 'override_exclude', 'dry_run', False)
    assert verdict(conn, MIX) == ('mix', 'acknowledged', 'on', True)
    assert verdict(conn, PART)[:2] == ('none', 'hand_off')
    # a second pass has nothing left to judge
    assert run(Store(conn), rules.load()) == {}


def test_a_rule_that_is_on_keeps_a_copy_off_feeds_through_the_apis_write_path(conn):
    flag(conn, COPY, 'liana flores - rises the moon (0:00-2:48)')
    text = rules.resources.files('plyr_moderation').joinpath('rules.toml').read_text()
    run(Store(conn), rules.load(text.replace('"dry_run"', '"on"')))
    assert events(conn, COPY)[-1][:2] == ('override_exclude', 'rule:full_copy')
    policy = conn.execute(
        'SELECT moderation_decision, moderation_write_source FROM plyr_index.track_policies WHERE record_uri = %s',
        (COPY,),
    ).fetchone()
    assert policy == ('exclude', 'moderation_log')


def test_a_review_that_moved_on_is_left_alone(conn):
    flag(conn, OWN, 'Mouton Rayé - Ihr Hirten, erwacht ! (0:00-1:48)')
    store = Store(conn)
    pending = store.waiting()[0]
    item = store.item(pending)
    # a person decides between the read and the write
    conn.execute(
        "INSERT INTO plyr_moderation.events (subject_uri, action, actor) VALUES (%s,'acknowledged','did:plc:nate')",
        (OWN,),
    )
    conn.commit()
    assert store.settle(pending, rules.judge(item, rules.load())) is None
    assert events(conn, OWN)[-1][1] == 'did:plc:nate'
    assert verdict(conn, OWN) is None


def test_reopened_by_a_person_goes_back_to_a_person(conn):
    flag(conn, OWN, 'Mouton Rayé - Ihr Hirten, erwacht ! (0:00-1:48)')
    run(Store(conn), rules.load())
    conn.execute(
        "INSERT INTO plyr_moderation.events (subject_uri, action, actor, via) VALUES (%s,'reopened','did:plc:nate','claude')",
        (OWN,),
    )
    conn.commit()
    run(Store(conn), rules.load())
    assert events(conn, OWN)[-1][0] == 'reopened'
    assert verdict(conn, OWN)[:2] == ('none', 'hand_off')


def test_a_dry_run_writes_nothing(conn):
    seed(conn)
    tally = run(Store(conn, dry_run=True), rules.load())
    assert tally['own_work:on'] == 1
    assert conn.execute('SELECT count(*) FROM plyr_moderation.rule_verdicts').fetchone()[0] == 0
    assert conn.execute("SELECT count(*) FROM plyr_moderation.events WHERE actor LIKE 'rule:%'").fetchone()[0] == 0
    assert Store(conn).waiting() == [
        Pending(s, i, i)
        for s, i in conn.execute('SELECT subject_uri, id FROM plyr_moderation.events ORDER BY id').fetchall()
    ]


def test_a_rule_switched_on_reaches_what_is_already_waiting(conn):
    seed(conn)
    run(Store(conn), rules.load())
    text = rules.resources.files('plyr_moderation').joinpath('rules.toml').read_text()
    at = text.index('name = "full_copy"')
    on = text[:at] + text[at:].replace('"dry_run"', '"on"', 1)
    assert run(Store(conn), rules.load(on)) == {'full_copy:on': 1}
    assert events(conn, COPY)[-1][:2] == ('override_exclude', 'rule:full_copy')
    assert verdict(conn, COPY) == ('full_copy', 'override_exclude', 'on', True)
    # the hand-off is still with a person
    assert verdict(conn, PART)[:2] == ('none', 'hand_off')
    assert run(Store(conn), rules.load(on)) == {}
