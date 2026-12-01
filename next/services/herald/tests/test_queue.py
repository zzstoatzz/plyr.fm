from plyr_herald import queue
from plyr_herald.decisions import Event

SITE = 'https://next.plyr.fm'
TRACK = 'at://did:plc:ncwcsl2uejt5ci5qgn7spgis/fm.plyr.track/3n3d7a7walp22'


def test_nothing_new_says_nothing():
    assert queue.render([], SITE) is None


def test_counts_kinds_and_lists_each_subject_once():
    events = [
        Event(1, TRACK, 'reported'),
        Event(2, TRACK, 'flagged_by_scan'),
        Event(3, TRACK, 'reported'),
        Event(4, 'did:plc:ncwcsl2uejt5ci5qgn7spgis', 'reported'),
    ]
    text = queue.render(events, SITE)
    assert text.splitlines() == [
        'new in the moderation queue: 3 reports, 1 scan flag',
        '· track: https://next.plyr.fm/track/trk_ncwcsl2uejt5ci5qgn7spgis.3n3d7a7walp22',
        '· account: did:plc:ncwcsl2uejt5ci5qgn7spgis',
        'https://next.plyr.fm/moderation',
    ]


def test_long_runs_are_cut():
    events = [Event(i, f'{TRACK}{i}', 'flagged_by_rule') for i in range(8)]
    text = queue.render(events, SITE)
    assert '· and 3 more' in text
    assert text.count('· track:') == 5
