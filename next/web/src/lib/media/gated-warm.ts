import type { Track } from '@plyr/next-core/api';
import { createGatedWarmer, isGatedTrack } from '@plyr/next-core/gated-warm';
import { api } from '$lib/api';
import { auth } from '$lib/auth';

const warmer = createGatedWarmer({
	signedIn: () => !!auth.getAuth().agent,
	playback: id => api.playback(id),
	warm: async record => (await import('./gated-audio')).warmProtectedAudio(record)
});

let agent = auth.getAuth().agent;
auth.subscribe(() => {
	const next = auth.getAuth().agent;
	if (next !== agent) { agent = next; warmer.forget(); }
});

/** resolves a gated track before it is pressed; true when this account can play it, null when not gated or signed out */
export const warmTrack = (track: Track) => warmer.warm(track);

/** warms a gated track and starts reading its audio: for a track about to play (its page is open, it's next) */
export async function readyTrack(track: Track): Promise<void> {
	if (!await warmer.warm(track)) return;
	const record = await warmer.record(track);
	if (record) await (await import('./gated-audio')).readAheadProtectedAudio(record).catch(() => undefined);
}
export { isGatedTrack };

/** Svelte action: warms a gated track's audio once its row comes into view or a pointer reaches it */
export function warmOnSight(node: Element, track: Track) {
	let current = track;
	if (!isGatedTrack(current)) return { update(next: Track) { current = next; } };
	const observer = new IntersectionObserver(entries => {
		if (entries.some(entry => entry.isIntersecting)) { void warmTrack(current); observer.disconnect(); }
	}, { rootMargin: '200px' });
	observer.observe(node);
	const near = () => void warmTrack(current);
	node.addEventListener('pointerenter', near);
	node.addEventListener('pointerdown', near);
	return {
		update(next: Track) { current = next; },
		destroy() { observer.disconnect(); node.removeEventListener('pointerenter', near); node.removeEventListener('pointerdown', near); }
	};
}

/** a bought track should start as fast as a public one: a slow start is reported with how long the press took */
export function timeGatedStart(audio: HTMLAudioElement, track: Track, started: number, signal: AbortSignal) {
	const resolved = Math.round(performance.now() - started);
	audio.addEventListener('playing', () => {
		const ms = Math.round(performance.now() - started);
		if (ms <= 1200 || signal.aborted) return;
		void api.reportPlaybackProblem(track.record.uri, { stage: 'startup', error: `slow gated start ${ms}ms (audio resolved at ${resolved}ms)`,
			platform: navigator.userAgent.slice(0, 160), version: 'web' }).catch(() => undefined);
	}, { once: true, signal });
}
