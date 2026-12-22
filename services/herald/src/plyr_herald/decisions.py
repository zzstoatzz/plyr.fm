"""Which moderation log entries become public posts, and what they say.

The rule is prod's (backend/_internal/transparency.py), kept for the same
reasons: post actions we took, never suspicions we hold. A scan flag or a
report is not a finding, and announcing one stains an uploader (or gives a
rival a button for it) before anyone has looked. What gets posted is an action
whose effect is already public: a label anyone can query, a track that stopped
showing up.

A later entry about the same subject replies under the newest post about it,
so a subject's history reads as one thread. An entry that undoes something
(allow, clear) is posted only as such a reply: on its own it would announce
that the subject was ever in question.

Posts never @-mention the uploader and never carry a link card: either would
notify about, or re-show, the thing that was acted on.
"""

from dataclasses import dataclass

from .links import display, list_url, track_url
from .text import MAX_CHARS, Segment, length

POLICY_URL = 'https://docs.plyr.fm/moderation'
SENSITIVE_URL = 'https://docs.plyr.fm/sensitive-content'
AI_URL = 'https://docs.plyr.fm/moderation#ai-generated-audio'

# always posted
ANNOUNCED = frozenset({'label_applied', 'label_negated', 'override_exclude'})
# posted only under an earlier post about the same subject
FOLLOW_UPS = frozenset({'override_allow', 'override_clear'})
# never posted, see the module docstring
PRIVATE = frozenset({'reported', 'flagged_by_scan', 'flagged_by_rule', 'acknowledged'})

REASON_MAX_CHARS = 120

_APPLIED = {
    'copyright-violation': 'its page and playback are off for everyone',
    'sexual': 'hidden from discovery unless you turn on sensitive audio, and never on shared radio. its link still plays',
    'porn': 'hidden from discovery unless you turn on sensitive audio, and never on shared radio. its link still plays',
    'ai': "its tracks count as tagged ai, so they're out of latest and for you unless you unhide ai",
}
_NEGATED = {
    'copyright-violation': 'its page and playback are back, and so is its place in discovery and radio',
    'sexual': 'it shows in discovery for everyone again',
    'porn': 'it shows in discovery for everyone again',
    'ai': 'its tracks show in latest and for you again',
}
_EXCLUDED = {
    'track': 'out of feeds, search and radio. its own page and link still work',
    'album': 'out of collections and search. its link still works',
    'playlist': 'out of collections and search. its link still works',
}


@dataclass(frozen=True)
class Event:
    id: int
    subject_uri: str
    action: str
    reason: str | None = None
    label_value: str | None = None
    # for a clear: the decision it withdraws (override_allow/override_exclude),
    # None when no decision was in effect
    cleared: str | None = None


@dataclass(frozen=True)
class Subject:
    """What an event is about, as a listener would name it."""

    noun: str  # track, album, playlist, account, comment, record
    url: str | None  # where it lives on next, None for accounts and comments


@dataclass(frozen=True)
class Post:
    event_id: int
    subject_uri: str
    segments: tuple[Segment, ...]


def subject_of(event: Event, site: str, list_kind: str | None = None) -> Subject:
    uri = event.subject_uri
    if uri.startswith('did:'):
        return Subject('account', None)
    collection = uri.removeprefix('at://').split('/')[1] if uri.count('/') >= 4 else ''
    if collection.endswith('.track'):
        return Subject('track', track_url(site, uri))
    if collection.endswith('.list'):
        kind = list_kind if list_kind in ('album', 'playlist') else 'playlist'
        return Subject(kind, list_url(site, uri, kind))
    if collection.endswith('.comment'):
        return Subject('comment', None)
    return Subject('record', None)


def is_publishable(event: Event, has_earlier_post: bool) -> bool:
    if event.action in ANNOUNCED:
        return True
    return event.action in FOLLOW_UPS and has_earlier_post


def _policy_url(value: str | None) -> str:
    if value in ('sexual', 'porn'):
        return SENSITIVE_URL
    if value == 'ai':
        return AI_URL
    return POLICY_URL


def _lines(event: Event, subject: Subject) -> tuple[str, str | None]:
    value = event.label_value
    noun = subject.noun
    if event.action == 'label_applied':
        return f'labeled {_article(noun)} {noun}: {value}', _APPLIED.get(value or '')
    if event.action == 'label_negated':
        return f'withdrew the {value} label from this {noun}', _NEGATED.get(value or '')
    if event.action == 'override_exclude':
        return f'removed {_article(noun)} {noun} from discovery', _EXCLUDED.get(noun)
    # allow / clear, only ever a reply under an earlier post. neither says the
    # subject is "back": a label can still keep it out
    if event.action == 'override_allow':
        return f'cleared this {noun}', 'a copyright label no longer keeps it out of discovery and radio'
    if event.cleared == 'override_exclude':
        return (
            f'withdrew the removal of this {noun}',
            'it shows in feeds, search and radio again, unless a label keeps it out',
        )
    if event.cleared == 'override_allow':
        return (
            f'withdrew the clearance of this {noun}',
            'a copyright label on it keeps it out of discovery and radio again',
        )
    return f'withdrew the earlier decision on this {noun}', None


def _article(noun: str) -> str:
    return 'an' if noun[:1] in 'aeiou' else 'a'


def render(event: Event, subject: Subject, has_earlier_post: bool) -> Post | None:
    if not is_publishable(event, has_earlier_post):
        return None
    headline, change = _lines(event, subject)
    head = [Segment(headline)]
    if change:
        head.append(Segment(f'\nwhat changes: {change}'))
    tail: list[Segment] = []
    if subject.url:
        tail += [Segment('\n'), Segment(display(subject.url), link=subject.url)]
    policy = _policy_url(event.label_value)
    tail += [Segment('\n'), Segment(display(policy, limit=60), link=policy)]

    reason = (event.reason or '').replace('_', ' ').strip()
    if reason:
        room = MAX_CHARS - length(head) - length(tail) - len('\nwhy: ')
        reason = reason[: min(REASON_MAX_CHARS, room)].rstrip()
    segments = head + ([Segment(f'\nwhy: {reason}')] if reason else []) + tail
    return Post(event_id=event.id, subject_uri=event.subject_uri, segments=tuple(segments))
