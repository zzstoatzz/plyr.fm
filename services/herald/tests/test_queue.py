from plyr_herald import queue
from plyr_herald.queue import Entry
from plyr_herald.text import plain

SITE = 'https://next.plyr.fm'
TRACK = 'at://did:plc:tebyc5u5qafmrqdmdmdgbb6c/fm.plyr.track/3n3zelhmhez22'
REVIEW = f'{SITE}/moderation?item=at%3A%2F%2Fdid%3Aplc%3Atebyc5u5qafmrqdmdmdgbb6c%2Ffm.plyr.track%2F3n3zelhmhez22'


def report(**kw):
    base = {
        'id': 1,
        'subject_uri': TRACK,
        'action': 'reported',
        'actor': 'did:plc:nate',
        'reason_type': 'other',
        'title': 'Snow Globe (Cold Take)',
        'owner': 'Euro City (Band)',
        'reporter': 'nate',
    }
    return Entry(**{**base, **kw})


def test_nothing_new_says_nothing():
    assert queue.render([], SITE) is None


def test_one_report_names_the_track_the_reporter_and_the_reason():
    segments = queue.render([report()], SITE)
    assert plain(segments).splitlines() == [
        'nate reported a track: Snow Globe (Cold Take) by Euro City (Band)',
        'something else · no note',
        'review it',
    ]
    links = [s.link for s in segments if s.link]
    assert links == [REVIEW, REVIEW]


def test_a_note_is_quoted_and_cut():
    text = plain(queue.render([report(reason_type='copyright', reason='this is my song ' * 20)], SITE))
    assert 'someone else\'s music · "this is my song' in text
    assert '…"' in text


def test_several_subjects_get_a_line_each_with_what_was_found():
    entries = [
        report(),
        report(id=2, reporter='pat'),
        Entry(
            3,
            TRACK + 'x',
            'flagged_by_scan',
            'scan:audd',
            reason='Marlow - Paper Tides (0:12-1:44)\nOther - Song (2:00-2:10)',
            title='Late Bloom',
            owner='vic',
        ),
        Entry(
            4,
            TRACK + 'y',
            'flagged_by_scan',
            'scan:cover',
            reason='high: sexual: nudity',
            title='night swim',
            owner='stellz',
        ),
        Entry(
            5, 'did:plc:grapefruit', 'flagged_by_rule', 'rule:volume', reason='24 tracks in a day', title='grapefruit'
        ),
    ]
    lines = plain(queue.render(entries, SITE)).splitlines()
    assert lines == [
        '4 new to look at',
        '· 2 reports: Snow Globe (Cold Take) by Euro City (Band) (something else · no note)',
        '· recording match: Late Bloom by vic (sounds like Marlow – Paper Tides (0:12-1:44))',
        '· cover check: night swim by stellz (cover: high: sexual: nudity)',
        '· flagged: grapefruit (uploaded 24 tracks in a day)',
        'open the queue',
    ]


def test_a_busy_account_says_why_it_matters():
    flag = Entry(
        5,
        'did:plc:grapefruit',
        'flagged_by_rule',
        'rule:volume',
        reason='24 tracks in a day',
        title='grapefruit',
        suggestion="claude thinks nothing's wrong: it's an old catalog moving over.",
    )
    assert plain(queue.render([flag], SITE)).splitlines() == [
        'please check an account: grapefruit',
        'uploaded 24 tracks in a day, which can mean spam or ai-generated audio',
        "claude thinks nothing's wrong: it's an old catalog moving over.",
        'review it',
    ]


def test_the_daily_message_leads_with_what_needs_a_person():
    segments = queue.rules_line([('allowed_before', 9), ('gone', 1)], 3, SITE)
    assert plain(segments).splitlines() == [
        '3 flagged items need your review: open the queue',
        '',
        '10 others were checked and closed automatically since yesterday:',
        '· 9 matched an artist already approved for that uploader',
        '· 1 has since been deleted',
        'see what was closed',
    ]
    assert [s.link for s in segments if s.link] == [f'{SITE}/moderation', f'{SITE}/moderation?show=done']


def test_the_daily_message_when_nothing_is_left():
    text = plain(queue.rules_line([('gone', 1)], 0, SITE))
    assert text.startswith(
        'nothing needs your review.\n\n1 flagged item was checked and closed automatically since yesterday:'
    )
    assert queue.rules_line([], 3, SITE) is None


def test_every_rule_fits_one_chat_message():
    segments = queue.rules_line([(rule, 1000) for rule in queue.RULE_WORDS], 1000, SITE)
    assert len(plain(segments)) <= queue.MAX_CHARS


def test_long_runs_are_cut():
    entries = [Entry(i, f'{TRACK}{i}', 'flagged_by_rule', 'rule:volume') for i in range(8)]
    text = plain(queue.render(entries, SITE))
    assert '· and 3 more' in text
    assert text.count('· flagged:') == 5
    assert 'something that was deleted' in text


def test_a_long_run_fits_one_chat_message():
    entries = [
        Entry(i, f'{TRACK}{i}', 'flagged_by_rule', 'rule:volume', reason='x' * 2000, title='t' * 640, owner='o' * 640)
        for i in range(8)
    ]
    segments = queue.render(entries, SITE)
    assert len(plain(segments)) <= queue.MAX_CHARS
    assert 'more' in plain(segments)
