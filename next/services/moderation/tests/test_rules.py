"""The rules against items shaped like the ones in next's queue on 2026-12-08."""

import pytest

from plyr_moderation import rules
from plyr_moderation.evidence import credited_to, recordings
from plyr_moderation.rules import Item, Opening, judge

TRACK = 'at://did:plc:a/fm.plyr.track/3k'
ON = rules.load(
    rules.resources.files('plyr_moderation').joinpath('rules.toml').read_text().replace('"dry_run"', '"on"')
)
SHIPPED = rules.load()


def scan(reason: str, id: int = 1) -> Opening:
    return Opening(id, 'flagged_by_scan', 'scan:audd', None, reason)


def track(reason: str, **fields) -> Item:
    return Item(subject=TRACK, openings=[scan(reason)], kind='track', **fields)


def test_flags_read_back_into_recordings():
    heard = recordings(
        'Fela Kuti - Unknown Soldier (0:00-17:24)\nFela Kuti - Unknown Soldier (Part 1 & 2) (7:48-17:24)\nnot a line'
    )
    assert [(h.artist, h.title, h.start, h.end) for h in heard] == [
        ('Fela Kuti', 'Unknown Soldier', 0, 1044),
        ('Fela Kuti', 'Unknown Soldier (Part 1 & 2)', 468, 1044),
    ]
    assert recordings('Someone - Long Set (1:02:03-1:10:00)')[0].start == 3723


def test_own_work_compares_names_like_osprey():
    assert credited_to('Mouton Rayé', 'Mouton Rayé', 'boulyprod', 'boulyprod.eurosky.social')
    assert credited_to('Floby IV', None, None, 'flo.by')
    assert not credited_to('ABC', 'ABC', None, None)  # too short to tell
    assert not credited_to('ALV', 'kualta', 'kualta', 'kualta.dev')


def test_the_artists_own_recording_is_nothing_wrong():
    verdict = judge(
        track('Mouton Rayé - Ihr Hirten, erwacht ! (0:00-1:48)', artist_name='Mouton Rayé', duration=108), SHIPPED
    )
    assert (verdict.rule, verdict.action, verdict.mode) == ('own_work', 'acknowledged', 'on')


def test_a_whole_recording_by_someone_else_is_a_full_copy():
    item = track(
        'liana flores - rises the moon (0:00-2:48)', artist_name='kualta', owner_handle='kualta.dev', duration=170
    )
    assert (judge(item, SHIPPED).rule, judge(item, SHIPPED).mode) == ('full_copy', 'dry_run')
    assert judge(item, ON).action == 'override_exclude'
    # once a person allowed one of the uploader's tracks, the rule leaves them to a person
    allowed = track('liana flores - rises the moon (0:00-2:48)', artist_name='kualta', duration=170, owner_allowed=True)
    assert judge(allowed, ON).action == 'hand_off'
    # without a known length the longest span heard stands in for it
    assert (
        judge(track('Fela Kuti - Zombie (0:00-10:36)', artist_name='brigettelacroix.bsky.social'), ON).rule
        == 'full_copy'
    )


def test_a_long_set_of_short_stretches_is_a_mix():
    reason = (
        'Degiheugi - Blues and Sushi (0:00-5:12)\nBoogie Belgique - Volta (29:36-34:24)\n'
        'Boogie Belgique - Blueberry Hill (5:36-7:48)'
    )
    verdict = judge(track(reason, artist_name='AddLine', duration=3600), SHIPPED)
    assert (verdict.rule, verdict.action, verdict.mode) == ('mix', 'acknowledged', 'on')
    # the same matches in a short upload aren't a mix
    assert judge(track(reason, artist_name='AddLine', duration=900), SHIPPED).action == 'hand_off'


def test_a_partial_match_is_handed_to_a_person_with_what_to_decide():
    verdict = judge(
        track('Kid Cudi - 50 Ways To Make A Record (0:24-1:48)', artist_name='I. B. Loud IVXX', duration=200), ON
    )
    assert verdict.action == 'hand_off'
    assert verdict.note == 'Kid Cudi – 50 Ways To Make A Record plays for 1:24 of 3:20'


def test_deleted_things_are_gone():
    item = Item(subject=TRACK, openings=[Opening(1, 'reported', 'did:plc:r', 'spam')], kind='track', present=False)
    assert judge(item, SHIPPED).rule == 'gone'


def test_a_repeat_report_without_a_note_is_already_decided():
    report = Opening(9, 'reported', 'did:plc:r', 'copyright')
    assert (
        judge(Item(TRACK, [report], 'track', decided_reasons=frozenset({'copyright'})), SHIPPED).rule
        == 'already_decided'
    )
    noted = Opening(9, 'reported', 'did:plc:r', 'copyright', 'it is literally the radio edit')
    verdict = judge(Item(TRACK, [noted], 'track', decided_reasons=frozenset({'copyright'})), SHIPPED)
    assert verdict.action == 'hand_off'
    assert verdict.note == 'reported for someone else\'s music: "it is literally the radio edit"'
    assert judge(Item(TRACK, [report], 'track'), SHIPPED).action == 'hand_off'


def test_nothing_second_guesses_a_person_who_reopened_it():
    item = Item(
        TRACK,
        [scan('Mouton Rayé - X (0:00-1:00)'), Opening(5, 'reopened', 'did:plc:nate')],
        'track',
        artist_name='Mouton Rayé',
    )
    verdict = judge(item, ON)
    assert (verdict.action, verdict.note) == ('hand_off', 'a person reopened it')


def test_rules_file_is_checked_when_loaded():
    with pytest.raises(ValueError, match='mode'):
        rules.load('[[rule]]\nname="gone"\nwhen="x"\ndo="nothing wrong"\nnote="x"\nmode="maybe"\n')
    with pytest.raises(ValueError, match='no check'):
        rules.load('[[rule]]\nname="vibes"\nwhen="x"\ndo="nothing wrong"\nnote="x"\nmode="on"\n')
    with pytest.raises(ValueError, match='do must'):
        rules.load('[[rule]]\nname="gone"\nwhen="x"\ndo="delete it"\nnote="x"\nmode="on"\n')


# kyefox.com's "Library Music Sampler" on 2026-12-14: every track matched one
# of two other names the uploader releases under
KYE = {'artist_name': 'Kye Fox', 'owner_handle': 'kyefox.com', 'owner_name': 'Kye Fox', 'duration': 228}


def test_an_artist_a_person_allowed_on_the_account_isnt_someone_elses():
    item = track('Vibrafox - Shadow Valley (0:00-3:48)', **KYE)
    assert (judge(item, ON).rule, judge(item, ON).action) == ('full_copy', 'override_exclude')
    allowed = track('Vibrafox - Shadow Valley (0:00-3:48)', **KYE, cleared_artists=frozenset({'vibrafox'}))
    verdict = judge(allowed, ON)
    assert (verdict.rule, verdict.action, verdict.mode) == ('allowed_before', 'acknowledged', 'on')
    # an artist nobody allowed still goes to a person
    other = track('Riley Reverb - Wonder (0:00-3:48)', **KYE, cleared_artists=frozenset({'vibrafox'}))
    assert judge(other, ON).rule == 'full_copy'


def test_a_volume_flag_on_an_account_already_labelled_ai_is_already_answered():
    flag = Opening(89, 'flagged_by_rule', 'rule:volume', None, '20 tracks in a day')
    account = 'did:plc:m4247k3y7qpbpw5opune7nvf'
    verdict = judge(Item(account, [flag], 'account', labelled_ai=True), SHIPPED)
    assert (verdict.rule, verdict.action, verdict.mode) == ('labelled_ai', 'acknowledged', 'on')
    verdict = judge(Item(account, [flag], 'account'), SHIPPED)
    assert (verdict.action, verdict.note) == ('hand_off', 'lots of uploads from one account at once')
    # a report on a labelled account is still a person's
    report = Opening(90, 'reported', 'did:plc:r', 'spam')
    assert judge(Item(account, [report], 'account', labelled_ai=True), SHIPPED).action == 'hand_off'


def test_a_mix_stays_a_mix_when_one_of_its_artists_was_allowed():
    reason = 'Degiheugi - Blues and Sushi (0:00-5:12)\nBoogie Belgique - Volta (29:36-34:24)'
    item = track(reason, artist_name='AddLine', duration=3600, cleared_artists=frozenset({'degiheugi'}))
    assert judge(item, SHIPPED).rule == 'mix'
