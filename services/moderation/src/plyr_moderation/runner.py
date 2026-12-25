"""One pass of the rules over everything waiting.

A rule that is on decides and its decision is recorded as `rule:<name>`; a
dry run leaves its verdict for a person to see; anything no rule fits is
handed to a person with a line on what to decide. Runs every ten minutes,
before the moderators hear about new items, so they only hear about what
the rules handed them. A waiting item is judged again each pass, so a rule
switched on (or a new rule) reaches what is already waiting; a verdict is
only written when it changed.
"""

import logging
from collections import Counter
from dataclasses import replace

from .aliases import Aliases, Deferred
from .rules import SCAN, UNSCANNED, Item, Rule, Verdict, judge
from .store import Store
from .triage import Config, Reader
from .triage import verdict as read_verdict

log = logging.getLogger(__name__)


def closable(item: Item) -> bool:
    """Triage may close only what the checks raised; a report someone made
    always reaches a person, with Claude's read beside it, and so does something
    no check could get through, since Claude can't hear it either."""
    return all(o.action in ('flagged_by_scan', 'flagged_by_rule') and o.actor != UNSCANNED for o in item.openings)


def asks_about_alias(item: Item, rules: list[Rule], said: Verdict | None) -> bool:
    """Whether to look up the artists a scan heard: once per review, and again
    when the rule was switched on since, so what it found is fresh."""
    at = next((i for i, rule in enumerate(rules) if rule.name == 'known_alias' and rule.mode != 'off'), None)
    if at is None or not item.only('flagged_by_scan', SCAN) or not item.others():
        return False
    if judge(item, rules[:at]).action != 'hand_off':
        return False
    return said is None or (said.rule == 'known_alias' and said.action != 'hand_off' and said.mode != rules[at].mode)


def run(
    store: Store,
    rules: list[Rule],
    reader: Reader | None = None,
    triage: Config | None = None,
    aliases: Aliases | None = None,
) -> Counter[str]:
    """Judges everything waiting; with a reader, what no rule fits is read by
    Claude once per review (at most `triage.per_run` a run). With `aliases`,
    the artists a scan heard are looked up before a rule calls it a copy."""
    tally: Counter[str] = Counter()
    reads = 0
    for item in store.waiting():
        subject = store.item(item)
        if aliases and asks_about_alias(subject, rules, item.said):
            try:
                subject = replace(subject, links=aliases.links(subject))
            except Deferred:
                tally['alias_deferred'] += 1
                continue
            except Exception:
                # still waiting for a person; the next run asks again
                log.exception('could not look up who %s matched', item.subject)
                tally['alias_failed'] += 1
                continue
        verdict = judge(subject, rules)
        # what an earlier run looked up stands until another rule decides
        if (
            item.said
            and item.said.rule == 'known_alias'
            and not subject.links
            and verdict.rule in ('none', 'full_copy')
            and subject.newest.action != 'reopened'
            and any(rule.name == 'known_alias' and rule.mode != 'off' for rule in rules)
        ):
            continue
        # like the rules, triage leaves alone what a person put back in the queue
        reopened = subject.newest.action == 'reopened'
        if verdict.rule == 'none' and not reopened:
            # read once per review: a run without a reader keeps what Claude said
            if item.said and item.said.rule == 'triage':
                continue
            if reader and triage and triage.mode != 'off':
                if reads >= triage.per_run:
                    tally['triage_deferred'] += 1
                else:
                    reads += 1
                    try:
                        answer = reader.read(subject, store.context(subject))
                        verdict = read_verdict(answer, triage.mode, may_close=closable(subject))
                    except Exception:
                        log.exception('triage could not read %s', item.subject)
                        tally['triage_failed'] += 1
                        # recorded, so a read that keeps failing isn't paid for every run
                        verdict = Verdict('triage', 'hand_off', 'on', f"claude couldn't read it: {verdict.note}"[:500])
        if verdict == item.said:
            continue
        store.settle(item, verdict)
        tally[f'{verdict.rule}:{verdict.mode}' if verdict.action != 'hand_off' else 'handed_off'] += 1
    return tally
