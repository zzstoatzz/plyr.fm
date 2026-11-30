"""The account's face: avatar, banner, bio, pinned post and label wording.

`python -m plyr_herald profile` makes the account match this file and changes
nothing that already does, so it is safe to run on every change.
"""

import base64
import hashlib
import io
import time
from datetime import UTC, datetime
from typing import Any

from atproto import exceptions, models
from PIL import Image, ImageDraw

from .bsky import Poster
from .text import MAX_CHARS, Segment, length

DISPLAY_NAME = 'plyr.fm moderation'
DESCRIPTION = (
    "plyr.fm's moderation account. we post here when we label a track or account, take a label off, "
    'or keep a track off feeds. new uploads go up every evening.\n\ndocs.plyr.fm/moderation'
)
PINNED = (
    Segment('what gets posted here:\n'),
    Segment('· labels we add or remove, and tracks we keep off feeds, with the reason\n'),
    Segment('· later decisions on the same track, as replies\n'),
    Segment("· the day's new uploads at 6pm central\n\n"),
    Segment("reports and scan flags aren't posted.\n\n"),
    Segment('docs.plyr.fm/moderation', link='https://docs.plyr.fm/moderation'),
)
assert length(PINNED) <= MAX_CHARS

# plain wording for the values plyr.fm defines; sexual and porn are bluesky's
# shared values, so their wording is bluesky's
LABEL_DEFINITIONS = [
    {
        'identifier': 'copyright-violation',
        'severity': 'inform',
        'blurs': 'none',
        'defaultSetting': 'ignore',
        'adultOnly': False,
        'locales': [
            {
                'lang': 'en',
                'name': 'copyright violation',
                'description': "uploaded without the rights holder's permission. plyr.fm keeps it out of discovery and radio.",
            }
        ],
    },
    {
        'identifier': 'ai',
        'severity': 'inform',
        'blurs': 'none',
        'defaultSetting': 'warn',
        'adultOnly': False,
        'locales': [
            {
                'lang': 'en',
                'name': 'ai-generated audio',
                'description': 'this account publishes ai-generated audio without tagging it ai.',
            }
        ],
    },
]
LABEL_VALUES = ['copyright-violation', 'sexual', 'porn', 'ai']
# what the labels land on: accounts and plyr.fm tracks, never bluesky posts
SUBJECT_TYPES = ['account', 'record']
SUBJECT_COLLECTIONS = ['fm.plyr.track']

INK = (13, 17, 23)
PALE = (217, 229, 255)
RING = (79, 134, 255)
TAG = (255, 191, 107)


def avatar() -> bytes:
    """the plyr.fm rings with a label tag clipped to one side."""
    size = 1000
    s = size / 84  # drawn on the mockup's 84-unit grid
    image = Image.new('RGB', (size, size), INK)
    draw = ImageDraw.Draw(image)

    def circle(r: float, **kw) -> None:
        draw.ellipse([(42 - r) * s, (42 - r) * s, (42 + r) * s, (42 + r) * s], **kw)

    circle(30, fill=PALE)
    circle(26, outline=RING, width=round(3 * s))
    circle(18, outline=RING, width=round(1.5 * s))
    circle(7, fill=RING)
    tag = [(56, 14), (70, 14), (73, 17), (73, 31), (63, 41), (46, 24)]
    draw.polygon([(x * s, y * s) for x, y in tag], fill=TAG, outline=INK, width=round(2.5 * s))
    draw.ellipse([(66 - 2.6) * s, (21 - 2.6) * s, (66 + 2.6) * s, (21 + 2.6) * s], fill=INK)
    return _png(image)


def banner() -> bytes:
    """a plain banner in the avatar's background color"""
    return _png(Image.new('RGB', (1500, 500), INK))


def _png(image: Image.Image) -> bytes:
    out = io.BytesIO()
    image.save(out, format='PNG', optimize=True)
    return out.getvalue()


def blob_cid(data: bytes) -> str:
    """The CID a PDS gives these bytes (CIDv1, raw, sha2-256), to tell whether
    the profile already shows this picture without downloading it."""
    digest = b'\x01\x55\x12\x20' + hashlib.sha256(data).digest()
    return 'b' + base64.b32encode(digest).decode().lower().rstrip('=')


def _plain(value: Any) -> Any:
    """a record as JSON, minus the $type markers the client adds to nested objects"""
    if isinstance(value, dict):
        return {k: _plain(v) for k, v in value.items() if k != '$type'}
    if isinstance(value, list):
        return [_plain(v) for v in value]
    return value


def _record(client: Any, did: str, collection: str) -> dict[str, Any]:
    value = client.com.atproto.repo.get_record(
        models.ComAtprotoRepoGetRecord.Params(repo=did, collection=collection, rkey='self')
    ).value
    record = value.model_dump(by_alias=True, exclude_none=True) if hasattr(value, 'model_dump') else dict(value)
    record['$type'] = collection
    return record


def _put(client: Any, did: str, collection: str, record: dict[str, Any]) -> None:
    client.com.atproto.repo.put_record(
        models.ComAtprotoRepoPutRecord.Data(repo=did, collection=collection, rkey='self', record=record)
    )


def _blob_link(record: dict[str, Any], field: str) -> str | None:
    return ((record.get(field) or {}).get('ref') or {}).get('$link')


def _pinned_text(client: Any, did: str, profile: dict[str, Any]) -> str | None:
    """The text of the account's pinned post, if it pinned one of its own."""
    uri = (profile.get('pinnedPost') or {}).get('uri') or ''
    prefix = f'at://{did}/app.bsky.feed.post/'
    if not uri.startswith(prefix):
        return None
    try:
        value = client.com.atproto.repo.get_record(
            models.ComAtprotoRepoGetRecord.Params(repo=did, collection='app.bsky.feed.post', rkey=uri[len(prefix) :])
        ).value
    except exceptions.BadRequestError:  # deleted: pin a fresh one
        return None
    return getattr(value, 'text', None) if not isinstance(value, dict) else value.get('text')


def sync(client: Any, did: str, poster: Poster) -> list[str]:
    """Brings the account in line with this file; returns what changed."""
    changed: list[str] = []
    profile = _record(client, did, 'app.bsky.actor.profile')
    if profile.get('displayName') != DISPLAY_NAME or profile.get('description') != DESCRIPTION:
        profile['displayName'], profile['description'] = DISPLAY_NAME, DESCRIPTION
        changed.append('name and bio')
    for field, picture in (('avatar', avatar()), ('banner', banner())):
        if _blob_link(profile, field) != blob_cid(picture):
            profile[field] = client.upload_blob(picture).blob.model_dump(by_alias=True)
            changed.append(field)
    replaced = None
    if _pinned_text(client, did, profile) != ''.join(segment.text for segment in PINNED):
        replaced = (profile.get('pinnedPost') or {}).get('uri')
        pinned = poster.post(PINNED)
        profile['pinnedPost'] = {'uri': pinned.uri, 'cid': pinned.cid}
        changed.append('pinned post')
    if changed:
        _put(client, did, 'app.bsky.actor.profile', profile)
    # the old pin is this file's earlier wording; drop it so the feed has one
    own = f'at://{did}/app.bsky.feed.post/'
    if replaced and replaced.startswith(own):
        client.com.atproto.repo.delete_record(
            models.ComAtprotoRepoDeleteRecord.Data(repo=did, collection='app.bsky.feed.post', rkey=replaced[len(own) :])
        )

    service = _record(client, did, 'app.bsky.labeler.service')
    policies = _plain(service.get('policies') or {})
    if (
        policies.get('labelValueDefinitions') != LABEL_DEFINITIONS
        or policies.get('labelValues') != LABEL_VALUES
        or service.get('subjectTypes') != SUBJECT_TYPES
        or service.get('subjectCollections') != SUBJECT_COLLECTIONS
    ):
        service['policies'] = {'labelValues': LABEL_VALUES, 'labelValueDefinitions': LABEL_DEFINITIONS}
        service['subjectTypes'], service['subjectCollections'] = SUBJECT_TYPES, SUBJECT_COLLECTIONS
        _put(client, did, 'app.bsky.labeler.service', service)
        changed.append('label wording')
    return changed


def redeclare(client: Any, did: str, pause: float, sleep: Any = time.sleep) -> None:
    """Takes the labeler declaration down and puts it back, so appviews forget the
    labeler and discover it again: its endpoint and key as the identity names them
    now, its stream from the start."""
    service = _record(client, did, 'app.bsky.labeler.service')
    client.com.atproto.repo.delete_record(
        models.ComAtprotoRepoDeleteRecord.Data(repo=did, collection='app.bsky.labeler.service', rkey='self')
    )
    sleep(pause)
    service['createdAt'] = datetime.now(UTC).isoformat().replace('+00:00', 'Z')
    _put(client, did, 'app.bsky.labeler.service', service)
