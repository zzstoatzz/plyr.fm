import { graphemes } from './profile-avatar.ts';
import { creditName } from './publishing/credit-name.ts';

/** the lexicon's limit on an artist name. */
export const NAME_GRAPHEMES = 64;

export interface NameField {
	/** what the field shows */
	value: string;
	/** the name listeners see when the field is empty */
	fallback: string;
	/** what to save, or undefined when the artist's saved name stays as it is; '' drops it */
	edit?: string;
	over: number;
}

/** a name as written, or undefined when it shows nothing readable. `creditName` itself drops the marks that keep some emoji whole. */
const readable = (name?: string) => creditName(name) ? name!.trim() : undefined;

/**
 * the artist name field in the profile editor. until it's typed in, it holds the name listeners
 * see now, wherever that comes from; that name is only saved to the profile once it's changed.
 */
export function nameField(state: { typed?: string; stored?: unknown; shown?: string; bluesky?: string; handle?: string | null }): NameField {
	const stored = typeof state.stored === 'string' ? readable(state.stored) : undefined;
	const shown = state.shown === state.handle || state.shown?.startsWith('did:') ? undefined : readable(state.shown);
	const current = stored ?? shown ?? readable(state.bluesky) ?? '';
	const value = state.typed ?? current;
	const typed = readable(value) ?? '';
	return {
		value,
		fallback: (stored ? readable(state.bluesky) : current) || state.handle || '',
		// emptying a name that was never saved here changes nothing
		edit: typed === current || (!typed && !stored) ? undefined : typed,
		over: Math.max(0, graphemes(typed) - NAME_GRAPHEMES)
	};
}
