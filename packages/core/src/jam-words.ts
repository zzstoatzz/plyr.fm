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

/** What became of songs someone put in the jam. */
export type JamAdded = 'added' | 'playing' | 'there' | 'private' | 'not ready' | 'full' | 'offline';

/** What to say about it. `playNow`: the songs are up next, so the message can offer to skip to them. */
export function jamAddedWords(added: JamAdded, count = 1): { words: string; good: boolean; playNow: boolean } {
	const songs = count === 1 ? '' : `${count} songs `;
	switch (added) {
		case 'added': return { words: `${songs}added to the jam`, good: true, playNow: true };
		case 'playing': return { words: `${songs}added to the jam`, good: true, playNow: false };
		case 'there': return { words: 'already up next in the jam', good: true, playNow: true };
		case 'private': return { words: 'only you can hear this, so it can’t go in the jam', good: false, playNow: false };
		case 'not ready': return { words: 'this can’t go in the jam yet', good: false, playNow: false };
		case 'full': return { words: 'the jam’s queue is full', good: false, playNow: false };
		case 'offline': return { words: 'the jam is reconnecting. try again in a moment', good: false, playNow: false };
	}
}

export const LEAVE_JAM_FOR_RADIO = 'the radio can’t play in a jam';
