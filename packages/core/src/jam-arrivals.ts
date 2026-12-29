const BACK_WITHIN_MS = 60_000;

/** Says who just came into a jam, each time the list of who's here changes. Nobody, the first time: you walked in on
 *  them. A lost connection isn't leaving, so someone back within a minute doesn't arrive again. */
export function jamArrivals(now = Date.now) {
  let here: readonly string[] | undefined;
  const left = new Map<string, number>();
  return (people: readonly string[], me: string | null | undefined) => {
    const before = here, at = now();
    here = people;
    if (!before) return [];
    for (const did of before) if (!people.includes(did)) left.set(did, at);
    return people.filter(did => {
      if (did === me || before.includes(did)) return false;
      const gone = left.get(did);
      left.delete(did);
      return gone === undefined || at - gone > BACK_WITHIN_MS;
    });
  };
}

const STAYS = 3_000, AT_MOST = 6_000;
/** How long the note about someone joining stays from now, given when it came up. It sits over other buttons, so people
 *  coming in one after another don't keep it there. */
export const noteStays = (since: number, now: number) => Math.max(0, Math.min(STAYS, since + AT_MOST - now));

/** How many pages of the jam you're in are on screen, so an arrival is only told where nobody can see it happen. */
let shown = 0;
export const peopleShown = {
  get any() { return shown > 0; },
  mount() { shown++; return () => { shown--; }; }
};
