"""One pass of the rules over everything waiting.

A rule that is on decides and its decision is recorded as `rule:<name>`; a
dry run leaves its verdict for a person to see; anything no rule fits is
handed to a person with a line on what to decide. Runs every ten minutes,
before the moderators hear about new items, so they only hear about what
the rules handed them. A waiting item is judged again each pass, so a rule
switched on (or a new rule) reaches what is already waiting; a verdict is
only written when it changed.
"""

from collections import Counter

from .rules import Rule, judge
from .store import Store


def run(store: Store, rules: list[Rule]) -> Counter[str]:
    tally: Counter[str] = Counter()
    for item in store.waiting():
        verdict = judge(store.item(item), rules)
        if verdict == item.said:
            continue
        store.settle(item, verdict)
        tally[f'{verdict.rule}:{verdict.mode}' if verdict.action != 'hand_off' else 'handed_off'] += 1
    return tally
