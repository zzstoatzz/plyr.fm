from plyr_herald import uploads
from plyr_herald.queue import MAX_CHARS
from plyr_herald.text import length, plain
from plyr_herald.uploads import Upload

SITE = 'https://plyr.fm'
URI = 'at://did:plc:tebyc5u5qafmrqdmdmdgbb6c/fm.plyr.track/3n3zelhmhez22'


def test_nothing_new_says_nothing():
    assert uploads.render([], SITE) is None


def test_one_upload_links_its_page():
    segments = uploads.render([Upload(URI, 'Snow Globe', 'Euro City', 1)], SITE)
    assert plain(segments) == 'new track: Snow Globe by Euro City'
    assert [s.link for s in segments if s.link] == [f'{SITE}/track/trk_tebyc5u5qafmrqdmdmdgbb6c.3n3zelhmhez22']


def test_a_big_album_stays_under_the_chat_limit():
    segments = uploads.render([Upload(URI, 'long title ' * 20, 'an artist', n) for n in range(40)], SITE)
    text = plain(segments)
    assert length(segments) <= MAX_CHARS
    named = text.count('\n· long title')
    assert text.startswith('40 new tracks') and text.endswith(f'and {40 - named} more')
