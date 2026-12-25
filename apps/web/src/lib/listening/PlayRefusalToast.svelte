<script lang="ts">
	import { untrack } from 'svelte';
	import { goto } from '$app/navigation';
	import { resolve } from '$app/paths';
	import { page } from '$app/state';
	import type { Track } from '@plyr/next-core/api';
	import { listenBlock } from '@plyr/next-core/listen-blocked';
	import type { WayIn } from '@plyr/next-core/access/ways-in';
	import { playRefusal, type PlayRefusalAction } from '@plyr/next-core/access/play-refusal';
	import { trackRefusalWays } from '$lib/access/refusal-ways';
	import { player } from '$lib/player.svelte';
	import { toast } from '$lib/toast.svelte';
	import { artistName, trackHref } from '$lib/tracks';

	// every failed play says why in one toast, with the one thing to do about it: rows and the dock stay their size
	const KEY = 'play-refusal';
	let failed: string | undefined; // the track the toast is about
	function run(action: PlayRefusalAction, track: Track) {
		if (action.kind === 'buy') window.open(action.url, '_blank', 'noopener,noreferrer');
		else if (action.kind === 'sign-in') void goto(resolve('/(app)/login') + '?' + new URLSearchParams({ return_to: trackHref(track) }));
		else void goto(trackHref(track));
	}

	function show(error: string, track: Track, found?: WayIn[]) {
		failed = track.id;
		const refusal = playRefusal(error, artistName(track), found);
		toast.add(refusal.message, refusal.type, refusal.action ? 6000 : undefined, refusal.action && { label: refusal.action.label, run: () => run(refusal.action!, track) }, KEY);
	}

	$effect(() => {
		const error = player.error;
		const track = player.current;
		if (!error && track && track.id === failed) { // pressed again: the old reason goes, a new one comes back if it fails again
			failed = undefined;
			untrack(() => toast.dismissKey(KEY));
		}
		if (!error || !track) return;
		const block = listenBlock(error);
		// now playing and the radio page show the reason themselves; the track's own page shows what a listener needs to get in
		if (untrack(() => player.nowPlaying || !!player.liveStation || (block && page.url.pathname === trackHref(track)))) return;
		if (block !== 'no-access' && block !== 'sign-in') {
			untrack(() => show(error, track));
			return;
		}
		// one toast, with the buy already in it: wait briefly for the artist's rules, then point at all the ways in
		let live = true;
		const late = new Promise<undefined>(done => setTimeout(done, 1200));
		void Promise.race([trackRefusalWays(track), late]).then(found => {
			if (live && player.error === error && player.current?.id === track.id) show(error, track, found);
		});
		return () => { live = false; };
	});
</script>
