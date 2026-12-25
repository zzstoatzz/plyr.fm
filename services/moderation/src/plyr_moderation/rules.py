"""The written rules (rules.toml) and how an open item is judged against them.

A rule fits or it doesn't; the first that fits decides. Nothing here guesses:
an item no rule fits is handed to a person with one line on what to decide.
"""

import tomllib
from dataclasses import dataclass, field
from importlib import resources
from typing import TYPE_CHECKING, Literal

from .evidence import Heard, credited_to, recordings

if TYPE_CHECKING:
    from .aliases import Link

Mode = Literal['off', 'dry_run', 'on']
# what each rule's `do` records in the moderation log
ACTIONS = {'nothing wrong': 'acknowledged', 'allow': 'override_allow', 'keep off feeds': 'override_exclude'}
SCAN = 'scan:audd'
# osprey gave up on scanning it (services/osprey store.INSERT_UNSCANNED)
UNSCANNED = 'rule:unscanned'
MIX_SECONDS = 20 * 60
FULL_SHARE = 0.9
MIX_SHARE = 0.25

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
class Rule:
    name: str
    when: str
    do: str
    note: str
    mode: Mode

    @property
    def action(self) -> str:
        return ACTIONS[self.do]


def load(text: str | None = None) -> list[Rule]:
    raw = tomllib.loads(text if text is not None else resources.files(__package__).joinpath('rules.toml').read_text())
    rules = [Rule(**entry) for entry in raw.get('rule', [])]
    for rule in rules:
        if rule.mode not in ('off', 'dry_run', 'on'):
            raise ValueError(f'rule {rule.name}: mode must be off, dry_run or on')
        if rule.do not in ACTIONS:
            raise ValueError(f'rule {rule.name}: do must be one of {", ".join(ACTIONS)}')
        if rule.name not in CHECKS:
            raise ValueError(f'rule {rule.name}: no check by that name in rules.py')
    return rules


@dataclass(frozen=True)
class Opening:
    """One entry that opened (or reopened) the review being judged."""

    id: int
    action: str
    actor: str
    reason_type: str | None = None
    reason: str | None = None


@dataclass(frozen=True)
class Item:
    subject: str
    # this review's opening entries, oldest first
    openings: list[Opening]
    kind: Literal['track', 'list', 'comment', 'account', 'other']
    # still indexed and not deleted (accounts always count as present)
    present: bool = True
    title: str | None = None
    artist_name: str | None = None
    owner_handle: str | None = None
    owner_name: str | None = None
    duration: int | None = None
    # report reasons in earlier reviews of this subject that a person closed
    decided_reasons: frozenset[str] = field(default_factory=frozenset)
    # a person ever allowed one of the uploader's tracks
    owner_allowed: bool = False
    # artists a person allowed on another of the uploader's tracks: the
    # uploader's other names, like a stage name Osprey can't tell is theirs
    cleared_artists: frozenset[str] = field(default_factory=frozenset)
    # the account carries plyr's ai label (accounts only)
    labelled_ai: bool = False
    # what ties an artist the check heard to the uploader's account, by
    # casefolded name (aliases.py); empty until it is looked up
    links: dict[str, 'Link'] = field(default_factory=dict)

    @property
    def owner(self) -> str:
        return self.subject.removeprefix('at://').split('/', 1)[0]

    @property
    def newest(self) -> Opening:
        return self.openings[-1]

    @property
    def heard(self) -> list[Heard]:
        return [h for o in self.openings if o.actor == SCAN for h in recordings(o.reason)]

    def only(self, action: str, actor: str | None = None) -> bool:
        return all(o.action == action and (actor is None or o.actor == actor) for o in self.openings)

    def others(self, cleared: bool = True) -> list[Heard]:
        """What the check heard that isn't credited to the uploader (nor, with
        `cleared`, to a name a person already allowed on their account)."""
        return [
            h
            for h in self.heard
            if not credited_to(h.artist, self.artist_name, self.owner_name, self.owner_handle)
            and not (cleared and h.artist.casefold() in self.cleared_artists)
        ]

    def length(self) -> int | None:
        return self.duration or (max((h.end for h in self.heard), default=0) or None)


@dataclass(frozen=True)
class Verdict:
    rule: str
    # a log action, or 'hand_off' when a person has to decide
    action: str
    mode: Literal['dry_run', 'on']
    note: str


def _gone(item: Item) -> bool:
    return item.kind in ('track', 'list', 'comment') and not item.present


def _own_work(item: Item) -> bool:
    return item.only('flagged_by_scan', SCAN) and bool(item.heard) and not item.others(cleared=False)


def _allowed_before(item: Item) -> bool:
    return item.only('flagged_by_scan', SCAN) and bool(item.heard) and not item.others()


def _known_alias(item: Item) -> bool:
    others = item.others()
    return (
        item.only('flagged_by_scan', SCAN)
        and bool(others)
        and all((link := item.links.get(h.artist.casefold())) and link.sure for h in others)
    )


def _labelled_ai(item: Item) -> bool:
    return item.kind == 'account' and item.labelled_ai and item.only('flagged_by_rule', 'rule:volume')


def _already_decided(item: Item) -> bool:
    return item.only('reported') and all(
        o.reason_type in item.decided_reasons and not (o.reason or '').strip() for o in item.openings
    )


def _full_copy(item: Item) -> bool:
    length = item.length()
    if item.kind != 'track' or not item.only('flagged_by_scan', SCAN) or not length or item.owner_allowed:
        return False
    return any(h.seconds >= FULL_SHARE * length for h in item.others())


def _mix(item: Item) -> bool:
    length = item.length()
    if item.kind != 'track' or not item.only('flagged_by_scan', SCAN) or not length or length < MIX_SECONDS:
        return False
    heard = item.others(cleared=False)
    distinct = {(h.artist.lower(), h.title.lower()) for h in heard}
    return len(distinct) >= 2 and all(h.seconds < MIX_SHARE * length for h in heard)


CHECKS = {
    'gone': _gone,
    'own_work': _own_work,
    'allowed_before': _allowed_before,
    'known_alias': _known_alias,
    'labelled_ai': _labelled_ai,
    'already_decided': _already_decided,
    'full_copy': _full_copy,
    'mix': _mix,
}


def _clock(seconds: int) -> str:
    return (
        f'{seconds // 3600}:{seconds % 3600 // 60:02d}:{seconds % 60:02d}'
        if seconds >= 3600
        else f'{seconds // 60}:{seconds % 60:02d}'
    )


def what_to_decide(item: Item) -> str:
    """One line on what a person has to decide, for an item no rule fits."""
    newest = item.newest
    if newest.action == 'reopened':
        return 'a person reopened it'
    reports = [o for o in item.openings if o.action == 'reported']
    if reports:
        latest = reports[-1]
        label = REASONS.get(latest.reason_type or 'other', 'something else')
        note = (latest.reason or '').strip().splitlines()
        said = f': "{note[0][:120]}"' if note else ''
        more = f' ({len(reports)} reports)' if len(reports) > 1 else ''
        return f'reported for {label}{said}{more}'
    others = item.others()
    if others:
        top = max(others, key=lambda h: h.seconds)
        length = item.length()
        share = f' of {_clock(length)}' if length else ''
        rest = f', and {len(others) - 1} more' if len(others) > 1 else ''
        return f'{top.artist} – {top.title} plays for {_clock(top.seconds)}{share}{rest}'
    if newest.actor == 'scan:cover':
        return 'the cover check flagged its cover'
    if newest.actor == 'rule:volume':
        return 'lots of uploads from one account at once'
    if newest.actor == UNSCANNED:
        return f'{newest.reason or "it could not be checked"}, so nothing has checked it'
    return 'flagged automatically; no rule covers it'


def judge(item: Item, rules: list[Rule]) -> Verdict:
    # a person asked to look again; no rule second-guesses that
    if item.newest.action != 'reopened':
        for rule in rules:
            if rule.mode == 'off':
                continue
            fits = CHECKS[rule.name](item)
            if rule.name == 'known_alias' and item.links:
                found = '; '.join(link.evidence for link in item.links.values())
                if not fits:
                    # it may be theirs: a person decides, and no later rule calls it a copy
                    return Verdict(rule.name, 'hand_off', 'on', f'{what_to_decide(item)}. {found}'[:500])
                return Verdict(rule.name, rule.action, rule.mode, f'{rule.note}: {found}'[:500])
            if fits:
                return Verdict(rule.name, rule.action, rule.mode, rule.note)
    return Verdict('none', 'hand_off', 'on', what_to_decide(item)[:500])
