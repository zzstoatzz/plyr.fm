"""Telling the moderators that something is waiting in the queue.

Reports and scan flags are never posted in public (see decisions.py), so
without this they only sit in the queue until someone opens it. Each run
sends every moderator one direct message covering what came in since the last
run. It names each item the way the queue does (title, who made it, why it's
there) and links each one straight to its review, so the message alone says
whether it needs looking at now.
"""

from collections.abc import Sequence
from dataclasses import dataclass
from urllib.parse import quote

from .text import Segment, length

# the entries that put a subject in the queue; 'acknowledged' takes one out
QUEUED = frozenset({'reported', 'flagged_by_scan', 'flagged_by_rule'})
LISTED = 5
# osprey's rule for an account with many new tracks in a day
VOLUME = 'rule:volume'
VOLUME_WHY = ', which can mean spam or ai-generated audio'
NOTE_CHARS = 140
NAME_CHARS = 80
# bluesky chat takes 1000 graphemes; a message over it fails every run
MAX_CHARS = 950

# packages/core/src/moderation.ts REPORT_REASONS
REASONS = {
    'copyright': "someone else's music",
    'sexual': "sexual content that isn't marked",
    'spam': 'spam',
    'harassment': 'harassment or hate',
    'impersonation': 'pretending to be someone',
    'other': 'something else',
}


@dataclass(frozen=True)
class Entry:
    """A queue entry with what the message names it by, read beside it."""

    id: int
    subject_uri: str
    action: str
    actor: str = ''
    reason_type: str | None = None
    reason: str | None = None
    # a track's title, an album or playlist's name, an account's display name
    title: str | None = None
    # display name of whoever made it
    owner: str | None = None
    # display name of the reporter
    reporter: str | None = None
    list_type: str | None = None
    # nothing has closed it since; the rules runner may have
    waiting: bool = True
    # Claude's read of it (services/moderation triage.py), when it has one
    suggestion: str | None = None


def review_url(site: str, uri: str) -> str:
    return f'{site}/moderation?item={quote(uri, safe="")}'


def noun(entry: Entry) -> str:
    uri = entry.subject_uri
    if uri.startswith('did:'):
        return 'account'
    if entry.list_type in ('album', 'playlist'):
        return entry.list_type
    collection = uri.removeprefix('at://').split('/')[1] if uri.count('/') >= 4 else ''
    if collection.endswith('.track'):
        return 'track'
    if collection.endswith('.comment'):
        return 'comment'
    return 'post'


def clip(text: str, limit: int) -> str:
    text = ' '.join(text.split())
    return text if len(text) <= limit else text[: limit - 1].rstrip() + '…'


def why(entry: Entry) -> str:
    """One line on why it's in the queue: the reason given, or what a check found."""
    first = (entry.reason or '').strip().splitlines()[0] if (entry.reason or '').strip() else ''
    if entry.action == 'reported':
        label = REASONS.get(entry.reason_type or '', 'something else')
        return (
            f'{label} · "{clip(entry.reason, NOTE_CHARS)}"'
            if entry.reason and entry.reason.strip()
            else f'{label} · no note'
        )
    first = clip(first, NOTE_CHARS)
    if entry.actor == 'scan:cover':
        return f'cover: {first}' if first else 'the cover check flagged it'
    if entry.actor == VOLUME and first:
        return f'uploaded {first}'
    if entry.action == 'flagged_by_scan':
        return f'sounds like {first.replace(" - ", " – ", 1)}' if first else 'matched a recording'
    return first or 'flagged automatically'


def _name(entry: Entry, site: str) -> list[Segment]:
    title = entry.title or ('an account' if entry.subject_uri.startswith('did:') else 'something that was deleted')
    parts = [Segment(clip(title, NAME_CHARS), review_url(site, entry.subject_uri))]
    if entry.owner and not entry.subject_uri.startswith('did:'):
        parts.append(Segment(f' by {clip(entry.owner, NAME_CHARS)}'))
    return parts


def _opening(entry: Entry, reports: int) -> str:
    if entry.action == 'reported':
        who = entry.reporter or 'someone'
        if reports > 1:
            return f'{reports} people reported {_article(noun(entry))} {noun(entry)}: '
        return f'{who} reported {_article(noun(entry))} {noun(entry)}: '
    if entry.actor == 'scan:cover':
        return f'the cover check flagged {_article(noun(entry))} {noun(entry)}: '
    if entry.action == 'flagged_by_scan':
        return f"{_article(noun(entry))} {noun(entry)} may be someone else's recording: "
    return f'please check {_article(noun(entry))} {noun(entry)}: '


def _kind(entry: Entry) -> str:
    if entry.action == 'reported':
        return 'reported'
    if entry.actor == 'scan:cover':
        return 'cover check'
    if entry.action == 'flagged_by_scan':
        return 'recording match'
    return 'flagged'


def _article(word: str) -> str:
    return 'an' if word[:1] in 'aeiou' else 'a'


# services/moderation/src/plyr_moderation/rules.toml, by why each closed what it
# did: after "1", then after any other number
RULE_WORDS = {
    'gone': ('has since been deleted', 'have since been deleted'),
    'own_work': ("matched the uploader's own recording", "matched the uploader's own recordings"),
    'known_alias': (
        'matched a recording the uploader made under another name',
        'matched recordings the uploader made under another name',
    ),
    'allowed_before': (
        'matched an artist already approved for that uploader',
        'matched an artist already approved for that uploader',
    ),
    'already_decided': (
        'repeated a report that was already answered',
        'repeated reports that were already answered',
    ),
    'mix': (
        'was a mix that plays short parts of other recordings',
        'were mixes that play short parts of other recordings',
    ),
    'full_copy': (
        "was a copy of someone else's recording, so it's now kept off feeds",
        "were copies of someone else's recordings, so they're now kept off feeds",
    ),
    'labelled_ai': (
        'was an account with lots of uploads that already has the ai label',
        'were accounts with lots of uploads that already have the ai label',
    ),
    'triage': ('looked fine to claude', 'looked fine to claude'),
}


def _closed_line(rule: str, count: int) -> str:
    one, many = RULE_WORDS.get(rule, (f'closed by the {rule.replace("_", " ")} rule',) * 2)
    return f'\n· {count} {one if count == 1 else many}'


def rules_line(closed: Sequence[tuple[str, int]], waiting: int, site: str) -> list[Segment] | None:
    """The day's message: what still needs a person, then what was closed without one. None when nothing was closed."""
    total = sum(count for _, count in closed)
    if not total:
        return None
    if waiting:
        left = [
            Segment(f'{waiting} flagged item{" needs" if waiting == 1 else "s need"} your review: '),
            Segment('open the queue', f'{site}/moderation'),
        ]
        others = 'other was' if total == 1 else 'others were'
    else:
        left = [Segment('nothing needs your review.')]
        others = 'flagged item was' if total == 1 else 'flagged items were'
    return [
        *left,
        Segment(f'\n\n{total} {others} checked and closed automatically since yesterday:'),
        *(Segment(_closed_line(rule, count)) for rule, count in closed),
        Segment('\n'),
        Segment('see what was closed', f'{site}/moderation?show=done'),
    ]


def render(entries: Sequence[Entry], site: str) -> list[Segment] | None:
    """One message for a run's new entries, None when there are none."""
    if not entries:
        return None
    # each subject once, named by its newest report (a person asked), else
    # its newest flag; reports are counted
    latest: dict[str, Entry] = {}
    reports: dict[str, int] = {}
    for entry in entries:
        if entry.action == 'reported':
            reports[entry.subject_uri] = reports.get(entry.subject_uri, 0) + 1
            latest[entry.subject_uri] = entry
        elif reports.get(entry.subject_uri, 0) == 0:
            latest[entry.subject_uri] = entry
    subjects = list(latest.values())
    if len(subjects) == 1:
        entry = subjects[0]
        return [
            Segment(_opening(entry, reports.get(entry.subject_uri, 0))),
            *_name(entry, site),
            Segment(f'\n{why(entry)}{VOLUME_WHY if entry.actor == VOLUME else ""}\n'),
            *([Segment(f'{clip(entry.suggestion, NOTE_CHARS * 2)}\n')] if entry.suggestion else []),
            Segment('review it', review_url(site, entry.subject_uri)),
        ]
    lines: list[list[Segment]] = []
    for entry in subjects[:LISTED]:
        count = reports.get(entry.subject_uri, 0)
        kind = f'{count} reports' if count > 1 else _kind(entry)
        line = [Segment(f'\n· {kind}: '), *_name(entry, site), Segment(f' ({why(entry)})')]
        if entry.suggestion:
            line.append(Segment(f'\n  {clip(entry.suggestion, NOTE_CHARS)}'))
        lines.append(line)
    while True:
        segments = [Segment(f'{len(subjects)} new to look at')]
        for line in lines:
            segments += line
        if len(subjects) > len(lines):
            segments.append(Segment(f'\n· and {len(subjects) - len(lines)} more'))
        segments += [Segment('\n'), Segment('open the queue', f'{site}/moderation')]
        if length(segments) <= MAX_CHARS or len(lines) == 1:
            return segments
        lines.pop()
