import type { Track } from '@plyr/next-core/api';
import type { TrackBuyers } from '@plyr/next-core/track-buyers';
import { releaseOwnership, trackOwnership, type Ownership, type OwnershipEvidence } from '@plyr/next-core/ownership';
import { auth } from '$lib/auth';
import { trackBuyers } from '$lib/track-extras';
import { isGatedTrack, warmTrack } from '$lib/media/gated-warm';

function viewer() {
	let did = $state(auth.getAuth().did ?? undefined);
	$effect(() => auth.subscribe(() => { did = auth.getAuth().did ?? undefined; }));
	return { get current() { return did; } };
}

function buyersOf(id: () => string | undefined) {
	let found = $state.raw<{ id: string; buyers: TrackBuyers }>();
	$effect(() => {
		const current = id();
		if (!current) return;
		let live = true;
		// quiet on failure: without the list, nothing claims ownership
		void trackBuyers.load(current).then(buyers => { if (live) found = { id: current, buyers }; }, () => {});
		return () => { live = false; };
	});
	return { get current() { const current = id(); return current ? (found?.id === current ? found.buyers : trackBuyers.peek(current)) : undefined; } };
}

/**
 * Whether the person looking owns `track` (core `trackOwnership`): every buy link, buy card and access panel reads
 * this, so none of them offers to sell a buyer what they already have. `rules` adds the artist's access rules
 * where a surface has read them, so a grant through a purchase rule counts too.
 */
export function ownership(track: () => Track | null | undefined, rules?: () => OwnershipEvidence['rules']) {
	const who = viewer();
	const buyers = buyersOf(() => track()?.id);
	let granted = $state<{ id: string; granted: boolean | null }>();
	$effect(() => {
		const current = track();
		if (!current || !who.current || !isGatedTrack(current)) return;
		let live = true;
		void warmTrack(current).then(answer => { if (live) granted = { id: current.id, granted: answer }; });
		return () => { live = false; };
	});
	return {
		get current(): Ownership | undefined {
			const current = track();
			if (!current) return undefined;
			return trackOwnership(current, { viewer: who.current, buyers: buyers.current, granted: granted?.id === current.id ? granted.granted : undefined, rules: rules?.() });
		},
	};
}

/** the same for a release, from the buyers of one of its tracks (a receipt for the release covers each of them) */
export function releaseOwned(release: () => { uri: string; artist: string; track?: string } | undefined) {
	const who = viewer();
	const buyers = buyersOf(() => release()?.track);
	return {
		get current(): Ownership | undefined {
			const current = release();
			return current ? releaseOwnership(current, { viewer: who.current, buyers: buyers.current }) : undefined;
		},
	};
}
