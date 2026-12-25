"""The runner against Postgres with next's real moderation migrations. Needs TEST_DATABASE_URL."""

import os
from dataclasses import replace
from pathlib import Path

import psycopg
import pytest

from plyr_moderation import rules, triage
from plyr_moderation.aliases import Deferred, Link
from plyr_moderation.runner import run
from plyr_moderation.store import Pending, Store

MIGRATIONS = Path(__file__).parents[3] / 'services' / 'api' / 'migrations'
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


KYE_A = 'at://did:plc:znbyv54us4ouk3tlma5hg5db/fm.plyr.track/wonder'
KYE_B = 'at://did:plc:znbyv54us4ouk3tlma5hg5db/fm.plyr.track/run'
PENNY = 'did:plc:m4247k3y7qpbpw5opune7nvf'


def kye(conn):
    conn.execute(
        'INSERT INTO plyr_index.track_records (record_uri, owner_did, title, artist_name, duration_seconds) VALUES '
        "(%s,'did:plc:znbyv54us4ouk3tlma5hg5db','Wonder','Kye Fox',264),"
        "(%s,'did:plc:znbyv54us4ouk3tlma5hg5db','Run','Kye Fox',132)",
        (KYE_A, KYE_B),
    )
    conn.execute(
        "INSERT INTO plyr_index.actor_identities (did, handle, display_name) VALUES ('did:plc:znbyv54us4ouk3tlma5hg5db','kyefox.com','Kye Fox')"
    )
    conn.commit()


def test_allowing_one_track_clears_that_artist_on_the_rest_of_the_account(conn):
    kye(conn)
    flag(conn, KYE_A, 'Vibrafox - Wonder (0:00-4:24)')
    flag(conn, KYE_B, 'Vibrafox - Run (0:00-2:12)')
    assert run(Store(conn), rules.load()) == {'full_copy:dry_run': 2}
    # nate allows one of them
    conn.execute(
        "INSERT INTO plyr_moderation.events (subject_uri, action, actor) VALUES (%s,'override_allow','did:plc:nate')",
        (KYE_A,),
    )
    conn.commit()
    assert run(Store(conn), rules.load()) == {'allowed_before:on': 1}
    assert events(conn, KYE_B)[-1][:2] == ('acknowledged', 'rule:allowed_before')


def test_a_rule_allowing_doesnt_clear_an_artist(conn):
    kye(conn)
    flag(conn, KYE_B, 'Vibrafox - Run (0:00-2:12)')
    conn.execute(
        "INSERT INTO plyr_moderation.events (subject_uri, action, actor) VALUES (%s,'override_allow','rule:triage')",
        (KYE_A,),
    )
    flag(conn, KYE_A, 'Vibrafox - Wonder (0:00-4:24)')
    run(Store(conn), rules.load())
    assert verdict(conn, KYE_B)[0] == 'full_copy'


def test_a_volume_flag_on_an_ai_labelled_account_closes(conn):
    conn.execute(
        "INSERT INTO plyr_moderation.events (subject_uri, action, actor, reason) VALUES (%s,'flagged_by_rule','rule:volume','20 tracks in a day')",
        (PENNY,),
    )
    conn.execute(
        'INSERT INTO plyr_index.account_label_policies (owner_did, operator_labels, observed_at_us) VALUES (%s,\'["ai"]\',1)',
        (PENNY,),
    )
    conn.commit()
    assert run(Store(conn), rules.load()) == {'labelled_ai:on': 1}
    assert events(conn, PENNY)[-1][:2] == ('acknowledged', 'rule:labelled_ai')


class FakeReader:
    def __init__(self, answers):
        self.answers = answers
        self.read_items = []
        self.contexts = []

    def read(self, item, context):
        self.read_items.append(item.subject)
        self.contexts.append(context)
        return self.answers[item.subject]


def test_triage_closes_what_its_sure_of_and_suggests_the_rest_once(conn):
    seed(conn)
    reader = FakeReader({PART: triage.Answer('nothing_wrong', True, 'a short sample in an original track')})
    config = triage.Config(mode='on')
    tally = run(Store(conn), rules.load(), reader, config)
    assert tally['triage:on'] == 1
    assert events(conn, PART)[-1] == ('acknowledged', 'rule:triage', 'claude: a short sample in an original track')
    assert reader.read_items == [PART]

    # a suggestion waits, and the same review isn't read again
    flag(conn, PART, 'Kid Cudi - 50 Ways To Make A Record (0:00-2:48)')
    reader.answers[PART] = triage.Answer('keep_off_feeds', True, 'the whole record')
    assert run(Store(conn), rules.load(), reader, config)['triage:dry_run'] == 1
    assert verdict(conn, PART) == ('triage', 'override_exclude', 'dry_run', False)
    assert run(Store(conn), rules.load(), reader, config) == {}
    assert len(reader.read_items) == 2


def test_triage_learns_from_a_person_undoing_it(conn):
    seed(conn)
    reader = FakeReader({PART: triage.Answer('nothing_wrong', True, 'fine')})
    run(Store(conn), rules.load(), reader, triage.Config(mode='on'))
    conn.execute(
        "INSERT INTO plyr_moderation.events (subject_uri, action, actor, reason) VALUES (%s,'reopened','did:plc:nate','it plays the whole verse')",
        (PART,),
    )
    conn.commit()
    other = 'at://did:plc:ibloud/fm.plyr.track/other'
    conn.execute(
        "INSERT INTO plyr_index.track_records (record_uri, owner_did, title, artist_name, duration_seconds) VALUES (%s,'did:plc:ibloud','Nite','I. B. Loud',300)",
        (other,),
    )
    flag(conn, other, 'Kid Cudi - Day N Nite (0:00-1:30)')
    reader.answers[other] = triage.Answer('needs_a_person', False, 'like the last one')
    run(Store(conn), rules.load(), reader, triage.Config(mode='on'))
    seen = reader.contexts[-1].precedents
    assert any(p.by.startswith('a person, undoing') and p.note == 'it plays the whole verse' for p in seen)
    assert verdict(conn, other)[:2] == ('triage', 'hand_off')


def test_a_read_that_fails_is_recorded_once(conn):
    seed(conn)

    class Broken:
        def read(self, item, context):
            raise RuntimeError('api down')

    tally = run(Store(conn), rules.load(), Broken(), triage.Config(mode='on'))
    assert tally['triage_failed'] == 1
    assert verdict(conn, PART)[:2] == ('triage', 'hand_off')
    # recorded, so it isn't read (and paid for) again every run
    assert run(Store(conn), rules.load(), Broken(), triage.Config(mode='on')) == {}


def test_triage_reads_at_most_per_run(conn):
    seed(conn)
    tally = run(Store(conn), rules.load(), FakeReader({}), triage.Config(mode='on', per_run=0))
    assert tally['triage_deferred'] == 1
    assert verdict(conn, PART)[:2] == ('none', 'hand_off')


def test_a_run_without_claude_keeps_what_claude_said(conn):
    seed(conn)
    reader = FakeReader({PART: triage.Answer('keep_off_feeds', True, 'the whole record')})
    run(Store(conn), rules.load(), reader, triage.Config(mode='on'))
    assert run(Store(conn), rules.load()) == {}
    assert verdict(conn, PART) == ('triage', 'override_exclude', 'dry_run', False)


def test_triage_never_closes_a_report(conn):
    conn.execute(
        "INSERT INTO plyr_moderation.events (subject_uri, action, actor, reason_type, reason) VALUES (%s,'reported','did:plc:r','harassment','mean')",
        (PART,),
    )
    conn.commit()
    reader = FakeReader({PART: triage.Answer('nothing_wrong', True, 'not harassment')})
    run(Store(conn), rules.load(), reader, triage.Config(mode='on'))
    assert verdict(conn, PART) == ('triage', 'acknowledged', 'dry_run', False)


def test_what_no_scan_could_check_is_left_for_a_person(conn):
    kye(conn)
    conn.execute(
        'INSERT INTO plyr_moderation.events (subject_uri, action, actor, reason) '
        "VALUES (%s,'flagged_by_rule','rule:unscanned','its audio couldn''t be checked after 3 tries')",
        (KYE_A,),
    )
    conn.commit()
    reader = FakeReader({KYE_A: triage.Answer('nothing_wrong', True, 'fine')})
    run(Store(conn), rules.load(), reader, triage.Config(mode='on'))
    assert events(conn, KYE_A)[-1][:2] == ('flagged_by_rule', 'rule:unscanned')
    assert verdict(conn, KYE_A) == ('triage', 'acknowledged', 'dry_run', False)


def test_a_flag_after_the_allow_clears_nothing(conn):
    kye(conn)
    flag(conn, KYE_A, 'Vibrafox - Wonder (0:00-4:24)')
    conn.execute(
        "INSERT INTO plyr_moderation.events (subject_uri, action, actor) VALUES (%s,'override_allow','did:plc:nate')",
        (KYE_A,),
    )
    conn.commit()
    flag(conn, KYE_A, 'Drake - Hotline Bling (0:00-4:24)')
    flag(conn, KYE_B, 'Drake - Hotline Bling (0:00-2:12)')
    run(Store(conn), rules.load())
    # still a person's (full_copy stands aside once the account has an allow)
    assert verdict(conn, KYE_B)[:2] == ('none', 'hand_off')


def test_triage_sees_the_uploaders_other_waiting_items(conn):
    kye(conn)
    flag(conn, KYE_B, 'Vibrafox - Run (0:00-2:12)')
    account = 'did:plc:znbyv54us4ouk3tlma5hg5db'
    conn.execute(
        "INSERT INTO plyr_moderation.events (subject_uri, action, actor, reason) VALUES (%s,'flagged_by_rule','rule:volume','26 tracks in a day')",
        (account,),
    )
    conn.commit()
    reader = FakeReader({account: triage.Answer('needs_a_person', False, 'check the matches')})
    run(Store(conn), rules.load(), reader, triage.Config(mode='on'))
    assert reader.read_items == [account]
    assert reader.contexts[0].waiting == [('Run', 'Vibrafox - Run (0:00-2:12)')]
    assert 'Run: Vibrafox - Run (0:00-2:12)' in triage.describe(
        Store(conn).item(Store(conn).waiting()[-1]), reader.contexts[0]
    )


class Lookup:
    """stands in for MusicBrainz, counting what it is asked"""

    def __init__(self, answer: dict[str, Link] | Exception) -> None:
        self.answer = answer
        self.asked: list[str] = []

    def links(self, item):
        self.asked.append(item.subject)
        if isinstance(self.answer, Exception):
            raise self.answer
        return self.answer


THEIRS = {'liana flores': Link(True, 'MusicBrainz lists it with their site')}
MAYBE = {'liana flores': Link(False, 'MusicBrainz lists it, but nothing there names this account')}


def with_modes(**modes: str) -> list[rules.Rule]:
    return [replace(rule, mode=modes.get(rule.name, rule.mode)) for rule in rules.load()]


def test_a_known_alias_is_looked_up_once_and_closes_when_the_rule_is_switched_on(conn):
    flag(conn, COPY, 'liana flores - rises the moon (0:00-2:48)')
    lookup = Lookup(THEIRS)
    assert run(Store(conn), rules.load(), aliases=lookup) == {'known_alias:dry_run': 1}
    assert verdict(conn, COPY) == ('known_alias', 'acknowledged', 'dry_run', False)
    # what it found stands, and full_copy never gets to call it a copy
    assert run(Store(conn), with_modes(full_copy='on'), aliases=lookup) == {}
    assert run(Store(conn), rules.load()) == {}
    assert len(lookup.asked) == 1
    assert run(Store(conn), with_modes(known_alias='on'), aliases=lookup) == {'known_alias:on': 1}
    assert events(conn, COPY)[-1][:2] == ('acknowledged', 'rule:known_alias')
    assert len(lookup.asked) == 2


def test_a_possible_alias_waits_for_a_person_not_for_claude(conn):
    flag(conn, COPY, 'liana flores - rises the moon (0:00-2:48)')
    reader = FakeReader({})
    config = triage.Config(mode='on')
    on = with_modes(known_alias='on', full_copy='on')
    assert run(Store(conn), on, reader, config, Lookup(MAYBE)) == {'handed_off': 1}
    assert run(Store(conn), on, reader, config, Lookup(MAYBE)) == {}
    assert verdict(conn, COPY)[:2] == ('known_alias', 'hand_off')
    assert reader.read_items == []


@pytest.mark.parametrize(('error', 'name'), [(Deferred(), 'alias_deferred'), (OSError('down'), 'alias_failed')])
def test_an_unanswered_lookup_leaves_the_item_for_the_next_run(conn, error, name):
    flag(conn, COPY, 'liana flores - rises the moon (0:00-2:48)')
    on = with_modes(full_copy='on')
    assert run(Store(conn), on, aliases=Lookup(error)) == {name: 1}
    assert verdict(conn, COPY) is None
    assert run(Store(conn), on, aliases=Lookup({})) == {'full_copy:on': 1}


def test_only_scans_no_other_rule_settles_are_looked_up(conn):
    seed(conn)
    conn.execute(
        "INSERT INTO plyr_moderation.events (subject_uri, action, actor, reason_type) VALUES (%s,'reported','did:plc:r','copyright')",
        (PART,),
    )
    conn.commit()
    lookup = Lookup({})
    run(Store(conn), rules.load(), aliases=lookup)
    assert lookup.asked == [COPY]
