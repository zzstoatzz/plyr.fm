<script lang="ts">
	import { untrack } from 'svelte';
	import { goto } from '$app/navigation';
	import { resolve } from '$app/paths';
	import { page } from '$app/state';
	import type { Track } from '@plyr/next-core/api';
	import { listenBlock } from '@plyr/next-core/listen-blocked';
	import { trackSpace } from '@plyr/next-core/access/policy';
	import { listPolicies } from '@plyr/next-core/access/policy-read';
	import type { WayIn } from '@plyr/next-core/access/ways-in';
	import { playRefusal, refusalWays, type PlayRefusalAction } from '@plyr/next-core/access/play-refusal';
	import { auth } from '$lib/auth';
	import { authConfig } from '$lib/auth-config';
	import { player } from '$lib/player.svelte';
	import { toast } from '$lib/toast.svelte';
	import { sellers, trackAlbums } from '$lib/track-extras';
	import { artistName, trackHref } from '$lib/tracks';

	// every failed play says why in one toast, with the one thing to do about it: rows and the dock stay their size
	const KEY = 'play-refusal';

	function ways(track: Track): Promise<WayIn[]> {
		return refusalWays(track, {
			space: trackSpace(track, authConfig.AUDIO_SPACE_TYPE),
			artist: did => sellers.load(did),
			album: track => trackAlbums.load(track),
			policies: (author, space) => listPolicies({ policyCollection: authConfig.NSID.policy, audioSpaceType: authConfig.AUDIO_SPACE_TYPE }, author, space),
			viewer: auth.getAuth().did ?? undefined,
			artistName: artistName(track)
		});
	}

	function run(action: PlayRefusalAction, track: Track) {
		if (action.kind === 'buy') window.open(action.url, '_blank', 'noopener,noreferrer');
		else if (action.kind === 'sign-in') void goto(resolve('/(app)/login') + '?' + new URLSearchParams({ return_to: trackHref(track) }));
		else void goto(trackHref(track));
	}

	function show(error: string, track: Track, found?: WayIn[]) {
		const refusal = playRefusal(error, artistName(track), found);
		toast.add(refusal.message, refusal.type, refusal.action ? 6000 : undefined, refusal.action && { label: refusal.action.label, run: () => run(refusal.action!, track) }, KEY);
	}

	$effect(() => {
		const error = player.error;
		const track = player.current;
		if (!error || !track) return;
		// now playing, the track's own page and the radio page already show the reason (and every way in)
		if (untrack(() => player.nowPlaying || !!player.liveStation || page.url.pathname === trackHref(track))) return;
		if (listenBlock(error) !== 'no-access') {
			untrack(() => show(error, track));
			return;
		}
		// one toast, with the buy already in it: wait briefly for the artist's rules, then point at all the ways in
		let live = true;
		const late = new Promise<undefined>(done => setTimeout(done, 1200));
		void Promise.race([ways(track), late]).then(found => {
			if (live && player.error === error && player.current?.id === track.id) show(error, track, found);
		});
		return () => { live = false; };
	});
</script>
