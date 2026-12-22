from plyr_herald.decisions import Event, render, subject_of
from plyr_herald.text import MAX_CHARS, length, plain

SITE = 'https://next.plyr.fm'
TRACK = 'at://did:plc:ncwcsl2uejt5ci5qgn7spgis/fm.plyr.track/3n3d7a7walp22'
ACCOUNT = 'did:plc:ncwcsl2uejt5ci5qgn7spgis'


def post(event: Event, earlier: bool = False, kind: str | None = None):
    return render(event, subject_of(event, SITE, kind), earlier)


def test_suspicions_are_never_posted():
    for action in ('reported', 'flagged_by_scan', 'flagged_by_rule', 'acknowledged'):
        assert post(Event(1, TRACK, action, reason='x'), earlier=True) is None


def test_undoing_is_posted_only_under_an_earlier_post():
    for action in ('override_allow', 'override_clear'):
        assert post(Event(1, TRACK, action)) is None
        assert 'back' not in plain(post(Event(1, TRACK, action), earlier=True).segments).split('\n')[0]


def test_a_clear_says_what_it_withdraws():
    def headline(cleared):
        return plain(post(Event(1, TRACK, 'override_clear', cleared=cleared), earlier=True).segments)

    assert headline('override_exclude').startswith('withdrew the removal of this track\nwhat changes: it shows')
    assert 'unless a label keeps it out' in headline('override_exclude')
    assert headline('override_allow').startswith('withdrew the clearance of this track')
    assert headline(None).startswith('withdrew the earlier decision on this track')
    assert 'what changes' not in headline(None)


def test_a_track_label_says_what_changes_and_links_the_track():
    rendered = post(
        Event(7, TRACK, 'label_applied', reason='full_commercial recording', label_value='copyright-violation')
    )
    text = plain(rendered.segments)
    assert text.startswith(
        'labeled a track: copyright-violation\nwhat changes: its page and playback are off for everyone'
    )
    assert 'why: full commercial recording' in text
    links = [s.link for s in rendered.segments if s.link]
    assert links == [f'{SITE}/track/trk_ncwcsl2uejt5ci5qgn7spgis.3n3d7a7walp22', 'https://docs.plyr.fm/moderation']


def test_an_account_label_has_no_subject_link_and_never_mentions():
    rendered = post(Event(8, ACCOUNT, 'label_applied', label_value='ai'))
    text = plain(rendered.segments)
    assert text.startswith('labeled an account: ai')
    assert '@' not in text
    assert [s.link for s in rendered.segments if s.link] == ['https://docs.plyr.fm/moderation#ai-generated-audio']


def test_lists_are_named_by_kind():
    album = 'at://did:plc:ncwcsl2uejt5ci5qgn7spgis/fm.plyr.list/3abc'
    text = plain(post(Event(9, album, 'override_exclude'), kind='album').segments)
    assert text.startswith('removed an album from discovery')
    assert '/album/alb_ncwcsl2uejt5ci5qgn7spgis.3abc' in ''.join(
        s.link or '' for s in post(Event(9, album, 'override_exclude'), kind='album').segments
    )


def test_a_long_reason_is_cut_to_fit_and_links_stay_whole():
    rendered = post(Event(10, TRACK, 'label_applied', reason='x' * 2000, label_value='sexual'))
    assert length(rendered.segments) <= MAX_CHARS
    assert rendered.segments[-1].link == 'https://docs.plyr.fm/sensitive-content'
    assert rendered.segments[-1].text == 'docs.plyr.fm/sensitive-content'
