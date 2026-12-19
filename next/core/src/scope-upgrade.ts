/** `added`: parts the set gained after it was first published, so sessions granted the older set lack them */
export type ScopeSet = { include: string; parts: readonly string[]; added?: readonly string[] };

/**
 * The scope to ask for when adding grants (teal.fm, reporting, the review queue) to a session.
 *
 * An account host checks every part of a request against the client's registered scope and
 * rejects the whole request if one part isn't registered. The scope a session holds is the
 * host's own wording of what it granted: it may put parameters in another order, or write
 * `authority=self` as the account's DID. It can also hold parts that an older build registered
 * and this one no longer does. Echoing it back verbatim is what broke "open the queue". So the
 * request is built only from this client's registered parts: those the session already holds,
 * matched by meaning rather than by spelling, plus the new ones.
 */
export function upgradeScope(registered: readonly string[], granted: string, parts: readonly string[], did?: string, sets: readonly ScopeSet[] = [], aliases: ReadonlyMap<string, string> = new Map()): string {
	const meaning = (part: string, owner?: string) => meaningOf(part, owner, aliases);
	const byMeaning = new Map(registered.map(part => [meaning(part), part]));
	const grantedMeanings = new Set(granted.split(' ').filter(Boolean).map(part => meaning(part, did)));
	const held = new Set<string>();
	for (const part of grantedMeanings) {
		const match = byMeaning.get(part);
		if (match) held.add(match);
	}
	// a host hands back a permission set as the parts it expanded to; a session holding all of a
	// set's parts (or, from an older sign-in, the same parts asked for one by one) asks for the set
	for (const set of sets) {
		if (!registered.includes(set.include)) continue;
		const covered = set.parts.map(part => meaning(part));
		// asking for the set again is how a session from the older set picks up what it gained
		const required = set.parts.filter(part => !set.added?.includes(part)).map(part => meaning(part));
		if (!held.has(set.include) && !required.every(part => grantedMeanings.has(part))) continue;
		held.add(set.include);
		for (const part of covered) { const match = byMeaning.get(part); if (match) held.delete(match); }
	}
	for (const part of parts) {
		if (!registered.includes(part)) throw new Error(`${part} is not in this client's registered scope`);
		held.add(part);
	}
	return registered.filter(part => held.has(part)).join(' ');
}

/** a scope part with its parameters sorted, the account's own DID read as `self`, and a service's two names as one */
function meaningOf(part: string, did: string | undefined, aliases: ReadonlyMap<string, string>): string {
	const at = part.indexOf('?');
	if (at < 0) return part;
	const params = [...new URLSearchParams(part.slice(at + 1))]
		.map(([key, value]) => [key, key === 'authority' && did && value === did ? 'self' : value])
		.map(([key, value]) => [key, key === 'aud' && aliases.has(value) && aliases.get(value)! < value ? aliases.get(value)! : value])
		.map(([key, value]) => `${key}=${value}`)
		.sort();
	return `${part.slice(0, at)}?${params.join('&')}`;
}
