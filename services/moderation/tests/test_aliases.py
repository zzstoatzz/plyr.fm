"""Known aliases, on MusicBrainz's answers for the artist behind the 2026-12-14 flags."""

import httpx
import pytest

from plyr_moderation import rules
from plyr_moderation.aliases import MOST_LOOKUPS, TRIES, Deferred, Link, MusicBrainz, names_account
from plyr_moderation.rules import Item, Opening, judge

KYE = 'did:plc:znbyv54us4ouk3tlma5hg5db'
SHIPPED = rules.load()
PAGES = ['https://kyefox.bandcamp.com/', 'https://kyefox.com/', 'https://bsky.app/profile/kyefox.com']


def person(name: str, id: str, ended: bool = False) -> dict:
    return {'type': 'is person', 'ended': ended, 'artist': {'id': id, 'name': name}}


def page(url: str, ended: bool = False) -> dict:
    return {'type': 'official homepage', 'ended': ended, 'url': {'resource': url}}


def catalog(**changes) -> dict[str, dict]:
    return {
        'riley': {'id': 'riley', 'name': 'Riley Reverb', 'relations': [person('Kye Fox', 'kye')]},
        'kye': {'id': 'kye', 'name': 'Kye Fox', 'relations': [page(p) for p in PAGES]},
        'else': {'id': 'else', 'name': 'Riley Reverbs Band', 'relations': []},
        **changes,
    }


def musicbrainz(entries: dict[str, dict], listeners: int = 1, busy: int = 0) -> tuple[MusicBrainz, list[str]]:
    asked: list[str] = []

    def answer(request: httpx.Request) -> httpx.Response:
        nonlocal busy
        asked.append(request.url.path)
        if request.url.host == 'api.listenbrainz.org':
            return httpx.Response(200, json=[{'artist_mbid': 'x', 'total_user_count': listeners}])
        if busy:
            busy -= 1
            return httpx.Response(503, json={'error': 'busy'})
        if request.url.path == '/ws/2/artist':
            return httpx.Response(200, json={'artists': [{'id': e['id'], 'name': e['name']} for e in entries.values()]})
        return httpx.Response(200, json=entries[request.url.path.rsplit('/', 1)[1]])

    return MusicBrainz(httpx.Client(transport=httpx.MockTransport(answer)), sleep=lambda _: None), asked


def flagged(artist: str = 'Riley Reverb', handle: str = 'kyefox.com', did: str = KYE, name: str = 'Kye Fox') -> Item:
    reason = f'{artist} - Hyperspace (0:00-5:00)'
    return Item(
        subject=f'at://{did}/fm.plyr.track/a',
        openings=[Opening(1, 'flagged_by_scan', 'scan:audd', None, reason)],
        kind='track',
        artist_name=name,
        owner_handle=handle,
        owner_name=name,
        duration=293,
    )


def test_an_alias_whose_listing_names_the_account_is_their_own_work():
    mb, _ = musicbrainz(catalog())
    link = mb.links(flagged())['riley reverb']
    assert link.sure
    assert 'as a project of Kye Fox' in link.evidence and 'https://kyefox.com/' in link.evidence
    item = Item(**{**flagged().__dict__, 'links': {'riley reverb': link}})
    verdict = judge(item, SHIPPED)
    assert (verdict.rule, verdict.action, verdict.mode) == ('known_alias', 'acknowledged', 'dry_run')
    assert link.evidence in verdict.note


def test_taking_the_artists_name_here_proves_nothing():
    mb, _ = musicbrainz(catalog())
    copycat = flagged(handle='kyefox.example', did='did:plc:copycat')
    link = mb.links(copycat)['riley reverb']
    assert not link.sure and 'nothing there names this account' in link.evidence
    verdict = judge(Item(**{**copycat.__dict__, 'links': {'riley reverb': link}}), SHIPPED)
    assert (verdict.rule, verdict.action) == ('known_alias', 'hand_off')
    # someone with neither the name nor the account gets nothing from it
    assert mb.links(flagged(handle='other.example', did='did:plc:other', name='Someone')) == {}


@pytest.mark.parametrize(
    ('entries', 'listeners', 'why'),
    [
        (catalog(), 461_120, 'anyone can edit it'),
        (catalog(twin={'id': 'twin', 'name': 'Riley Reverb', 'relations': []}), 1, '2 artists there share that name'),
    ],
)
def test_a_doubtful_listing_goes_to_a_person(entries, listeners, why):
    link = musicbrainz(entries, listeners)[0].links(flagged())['riley reverb']
    assert not link.sure and why in link.evidence


def test_ended_links_and_near_names_do_not_count():
    ended = catalog(riley={'id': 'riley', 'name': 'Riley Reverb', 'relations': [person('Kye Fox', 'kye', ended=True)]})
    assert musicbrainz(ended)[0].links(flagged()) == {}
    assert musicbrainz(catalog())[0].links(flagged(artist='Riley')) == {}


def test_every_artist_heard_has_to_be_theirs():
    item = flagged()
    both = Opening(1, 'flagged_by_scan', 'scan:audd', None, 'Riley Reverb - A (0:00-4:50)\nKid Cudi - B (0:10-1:00)')
    item = Item(**{**item.__dict__, 'openings': [both], 'links': {'riley reverb': Link(True, 'theirs')}})
    verdict = judge(item, SHIPPED)
    assert (verdict.rule, verdict.action) == ('known_alias', 'hand_off')


@pytest.mark.parametrize(
    ('url', 'handle', 'same'),
    [
        ('https://www.KyeFox.com/music', 'kyefox.com', True),
        ('https://bsky.app/profile/kyefox.com', 'kyefox.com', True),
        (f'https://bsky.app/profile/{KYE}', 'handle.invalid', True),
        ('https://bsky.app/profile/handle.invalid', 'handle.invalid', False),
        ('https://kyefox.com.evil.example/', 'kyefox.com', False),
        ('https://evil.example/kyefox.com', 'kyefox.com', False),
        ('https://bsky.app/profile/kyefox.com.evil.example', 'kyefox.com', False),
        ('https://kyefox.bandcamp.com/', 'kyefox.com', False),
        ('https://kyefox.com/', None, False),
    ],
)
def test_a_page_is_the_accounts_only_when_it_is_exactly_theirs(url, handle, same):
    assert names_account(url, handle, KYE) is same


def test_it_waits_out_a_busy_musicbrainz_and_asks_once_per_artist():
    mb, asked = musicbrainz(catalog(), busy=2)
    first = mb.links(flagged())
    count = len([p for p in asked if p.startswith('/ws/2')])
    assert count == 5  # two busy answers, then the search, the project and the person
    assert mb.links(flagged()) == first
    assert len([p for p in asked if p.startswith('/ws/2')]) == count


def test_a_musicbrainz_that_stays_busy_is_left_alone_for_the_run():
    mb, asked = musicbrainz(catalog(), busy=99)
    for artist in ('Riley Reverb', 'Vibrafox'):
        with pytest.raises(Deferred):
            mb.links(flagged(artist=artist))
    assert len(asked) == TRIES


def test_a_flood_of_names_is_spread_over_runs():
    mb, _ = musicbrainz({})
    for i in range(MOST_LOOKUPS):
        mb.links(flagged(artist=f'Artist Number {i}'))
    with pytest.raises(Deferred):
        mb.links(flagged(artist='One Too Many'))
