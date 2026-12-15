"""What Claude's answers turn into, and what it's shown."""

import json
from types import SimpleNamespace

import pytest

from plyr_moderation import triage
from plyr_moderation.rules import Item, Opening
from plyr_moderation.triage import Answer, Context, Precedent, verdict

PART = Item(
    'at://did:plc:ibloud/fm.plyr.track/part',
    [Opening(1, 'flagged_by_scan', 'scan:audd', None, 'Kid Cudi - 50 Ways To Make A Record (0:24-1:48)')],
    'track',
    title='50 Ways to Leave Another',
    artist_name='I. B. Loud',
    owner_handle='ibloud.xyz',
    duration=139,
)


def test_only_a_sure_nothing_wrong_decides_and_only_when_on():
    sure = Answer('nothing_wrong', True, 'a short sample inside an original track')
    assert verdict(sure, 'on') == triage.Verdict(
        'triage', 'acknowledged', 'on', 'claude: a short sample inside an original track'
    )
    assert verdict(sure, 'dry_run').mode == 'dry_run'
    assert verdict(Answer('nothing_wrong', False, 'x'), 'on').mode == 'dry_run'


def test_restrictive_answers_are_only_ever_suggestions():
    for decision in ('keep_off_feeds', 'allow'):
        v = verdict(Answer(decision, True, 'the whole release, as is'), 'on')
        assert v.mode == 'dry_run'
        assert v.note.startswith('claude suggests ')
    v = verdict(Answer('needs_a_person', False, 'ask whether Vibrafox is theirs'), 'on')
    assert (v.action, v.note) == ('hand_off', 'claude: ask whether Vibrafox is theirs')


def test_refusals_and_cut_off_answers_are_not_decisions():
    with pytest.raises(RuntimeError):
        triage.answer_from(SimpleNamespace(stop_reason='refusal', content=[]))
    text = json.dumps({'decision': 'nothing_wrong', 'sure': True, 'reason': ' fine \n'})
    message = SimpleNamespace(stop_reason='end_turn', content=[SimpleNamespace(type='text', text=text)])
    assert triage.answer_from(message) == Answer('nothing_wrong', True, 'fine')


def test_claude_sees_the_uploaders_tracks_and_what_people_decided():
    context = Context(
        tracks=[('50 Ways to Leave Another', 'I. B. Loud')],
        precedents=[
            Precedent('Other Edit', 'I. B. Loud', 'Kid Cudi - Day N Nite (0:00-0:40)', 'acknowledged', 'a person'),
            Precedent(
                'Rip', 'x', 'y', 'override_clear', 'a person, undoing your earlier answer,', 'it was a full copy'
            ),
        ],
    )
    text = triage.describe(PART, context)
    assert 'Kid Cudi - 50 Ways To Make A Record (0:24-1:48)' in text
    assert "the uploader's tracks (1)" in text
    assert 'a person decided acknowledged' in text
    assert 'undoing your earlier answer, decided override_clear ("it was a full copy")' in text


def test_the_shipped_config_reads():
    config = triage.load()
    assert config.mode in ('off', 'dry_run', 'on')
    assert config.per_run > 0
    with pytest.raises(ValueError):
        triage.load('[triage]\nmode = "always"\n')
    assert triage.load('').mode == 'off'


def test_long_reasons_end_on_a_word():
    text = ' '.join(['original'] * 80)
    clipped = triage.clip(text)
    assert len(clipped) <= 400
    assert clipped.endswith('original…')
    assert triage.clip('short') == 'short'
