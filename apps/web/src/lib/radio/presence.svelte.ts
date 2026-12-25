import { countListener } from '@plyr/next-core/count-listener';
import { authConfig } from '$lib/auth-config';
import { player } from '$lib/player.svelte';

let session: string | undefined;

/** Counts this page among a station's listeners for as long as the station plays here. */
$effect.root(() => {
	$effect(() => {
		const station = player.liveListening ? player.liveStation : undefined;
		if (station) return countListener(authConfig.JAM_COORDINATOR_URL, station.slug, session ??= crypto.randomUUID());
	});
});
