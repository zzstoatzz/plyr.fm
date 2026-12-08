"""One pass of the rules over everything waiting: each review gets one verdict.

A rule that is on decides and its decision is recorded as `rule:<name>`; a
dry run leaves its verdict for a person to see; anything no rule fits is
handed to a person with a line on what to decide. Runs every ten minutes,
before the moderators hear about new items, so they only hear about what
the rules handed them.
"""

from collections import Counter

from .rules import Rule, judge
from .store import Store


def run(store: Store, rules: list[Rule]) -> Counter[str]:
    tally: Counter[str] = Counter()
    while True:
        pending = store.unjudged()
        if not pending:
            return tally
        progressed = False
        for item in pending:
            verdict = judge(store.item(item), rules)
            store.settle(item, verdict)
            tally[f'{verdict.rule}:{verdict.mode}' if verdict.action != 'hand_off' else 'handed_off'] += 1
            progressed = True
        # a dry run writes nothing, so the same items would come back
        if store.dry_run or not progressed:
            return tally
