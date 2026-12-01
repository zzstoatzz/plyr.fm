"""Telling the moderators that something is waiting in the queue.

Reports and scan flags are never posted in public (see decisions.py), so
without this they only sit in the queue until someone opens it. Each run
sends every moderator one direct message covering what came in since the last
run. The message names the queue, not the uploader: it's for the people who
decide, and it says what came in, not what to think of it.
"""

from collections import Counter
from collections.abc import Sequence

from .decisions import Event, subject_of

# the entries that put a subject in the queue; 'acknowledged' takes one out
QUEUED = frozenset({'reported', 'flagged_by_scan', 'flagged_by_rule'})

_KIND = {
    'reported': ('report', 'reports'),
    'flagged_by_scan': ('scan flag', 'scan flags'),
    'flagged_by_rule': ('rule flag', 'rule flags'),
}
LISTED = 5


def render(events: Sequence[Event], site: str) -> str | None:
    """One message for a run's new entries, None when there are none."""
    if not events:
        return None
    counts = Counter(e.action for e in events)
    parts = [f'{n} {_KIND[action][0 if n == 1 else 1]}' for action, n in sorted(counts.items(), key=lambda kv: -kv[1])]
    lines = [f'new in the moderation queue: {", ".join(parts)}']
    seen: list[str] = []
    for event in events:
        if event.subject_uri not in seen:
            seen.append(event.subject_uri)
    for uri in seen[:LISTED]:
        subject = subject_of(Event(id=0, subject_uri=uri, action='reported'), site)
        lines.append(f'· {subject.noun}: {subject.url or uri}')
    if len(seen) > LISTED:
        lines.append(f'· and {len(seen) - LISTED} more')
    lines.append(f'{site}/moderation')
    return '\n'.join(lines)
