/** Who you're in a jam with, in a few words, for beside the track that's playing. */
export function jamWith(people: readonly string[], count: number, me: string | null | undefined, name: (did: string) => string | undefined): string {
	const others = people.filter(did => did !== me);
	const more = count - (people.length - others.length) - 1;
	if (!others.length) return 'jam';
	const first = name(others[0]) ?? 'someone';
	return more > 0 ? `jam with ${first} +${more}` : `jam with ${first}`;
}

/** Who added a track to a jam, from the key the jams service gives it. Jams from before it did say nothing. */
export const addedBy = (key: string | undefined): string | undefined => /^(did:[a-z]+:[^/]+)\//.exec(key ?? '')?.[1];

/** Everyone in the jam: "you, mara and theo", or the first two and how many more. */
export function jamPeople(names: readonly string[], count: number): string {
	if (count < 2) return 'nobody else is here yet';
	const shown = names.slice(0, count > 3 ? 2 : count - 1);
	const last = count > 3 ? undefined : names[count - 1];
	return `${shown.join(', ')} and ${last ?? `${count - shown.length} more`}`;
}
