from datetime import UTC, datetime

from plyr_herald import card
from plyr_herald.digest import Digest, alt_text, listable_track, replies, root_text, track_item
from plyr_herald.text import MAX_CHARS, length, plain

SITE = 'https://next.plyr.fm'
SINCE = datetime(2026, 11, 22, 18, tzinfo=UTC)


def track(rkey: str, title: str, artist: str, created: str = '2026-11-23T10:30:51Z', **access) -> dict:
    return {
        'id': f'trk_zhcehhukgwhdt2mnokes2tui.{rkey}',
        'record': {'uri': f'at://did:plc:zhcehhukgwhdt2mnokes2tui/fm.plyr.track/{rkey}'},
        'metadata': {'title': title, 'created_at': created},
        'artist': {
            'did': 'did:plc:zhcehhukgwhdt2mnokes2tui',
            'profile': {'handle': 'akai.delve.town', 'display_name': artist},
        },
        'media': {'artwork': None},
        'access': {'visibility': 'public', 'gate': None, 'space_uri': None, **access},
        'moderation': {'self_labels': [], 'operator_labels': [], 'account_labels': []},
    }


def test_only_tracks_anyone_can_play_are_listed():
    assert listable_track(track('a', 'Round One', 'akai'), SINCE)
    assert not listable_track(track('b', 'memo', 'nate', space_uri='at://x/space/y'), SINCE)
    assert not listable_track(track('c', 'memo', 'nate', visibility='supporters'), SINCE)
    assert not listable_track(track('d', 'old', 'akai', created='2026-11-01T00:00:00Z'), SINCE)
    ai = track('e', 'prompted', 'bot')
    ai['moderation']['account_labels'] = ['ai']
    assert not listable_track(ai, SINCE)


def test_root_names_up_to_three_artists():
    items = tuple(
        track_item(track(str(i), f't{i}', name), SITE)
        for i, name in enumerate(['akai', 'a hangry mouse', 'Woody Melling'])
    )
    assert (
        plain(root_text(Digest('2026-11-23', items, ())))
        == 'new on plyr.fm today: 3 tracks from akai, a hangry mouse and Woody Melling'
    )
    more = items + tuple(track_item(track(f'x{i}', 't', f'artist {i}'), SITE) for i in range(3))
    assert plain(root_text(Digest('2026-11-23', more, ()))).endswith('Woody Melling and 3 others')


def test_replies_list_every_track_within_the_limit():
    items = tuple(
        track_item(track(f'r{i}', 'a long title ' * 8, 'someone with a long name' * 2), SITE) for i in range(12)
    )
    posts = replies(Digest('2026-11-23', items, ()))
    assert all(length(p) <= MAX_CHARS for p in posts)
    links = [s.link for p in posts for s in p if s.link]
    assert links == [item.url for item in items]


def test_card_and_alt_text():
    items = tuple(track_item(track(str(i), f'title {i}', 'akai'), SITE) for i in range(3))
    picture = card.render(items, 'sun · nov 23', 3, lambda url: None)
    assert picture[:2] == b'\xff\xd8' and len(picture) < 950_000
    assert alt_text(Digest('2026-11-23', items, ()), 'sun · nov 23').splitlines() == [
        'new on plyr.fm, sun · nov 23:',
        'title 0 by akai',
        'title 1 by akai',
        'title 2 by akai',
    ]
