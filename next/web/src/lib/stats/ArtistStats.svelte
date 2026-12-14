<script lang="ts">
	/** One artist's stats, built like everyone's: who liked and added their tracks in the range, then where they fit
	 *  among the sounds and every track by plays (all time: dated plays per artist come later). */
	import { resolve } from '$app/paths';
	import type { Artist, ArtistMetrics, StatsPeople, StatsRange, Track } from '@plyr/next-core/api';
	import { api } from '$lib/api';
	import { loadAtlas } from '$lib/atlas/catalog';
	import type { AtlasData } from '@plyr/next-core/atlas/types';
	import ImmersiveWash from '$lib/ui/ImmersiveWash.svelte';
	import LoadMore from '$lib/ui/LoadMore.svelte';
	import Loading from '$lib/ui/Loading.svelte';
	import PeopleView from './PeopleView.svelte';
	import RankedTrack from './RankedTrack.svelte';
	import { rangeSpan } from './ranges';
	import { artistSounds } from './sounds';

	let { actor, range, onartist }: { actor: string; range: StatsRange; onartist?: (artist: Artist | undefined) => void } = $props();

	let artist = $state.raw<Artist>();
	let metrics = $state.raw<ArtistMetrics>();
	let tracks = $state.raw<Track[]>();
	let people = $state.raw<StatsPeople>();
	let rank = $state<number>();
	let artistCount = $state<number>();
	let atlas = $state.raw<AtlasData>();
	let missing = $state(false);
	let failed = $state(false);
	let peopleFailed = $state(false);
	let peopleRetry = $state(0);
	let retry = $state(0);
	let shown = $state(25);

	async function allTracks(did: string, signal: AbortSignal) {
		const found: Track[] = [];
		let cursor: string | undefined;
		for (let page = 0; page < 20; page += 1) {
			const next = await api.tracks({ artist_did: did, limit: 100, cursor }, signal);
			found.push(...next.data);
			if (!next.has_more || !next.next_cursor) break;
			cursor = next.next_cursor;
		}
		return found;
	}

	$effect(() => {
		retry;
		const chosen = actor;
		const request = new AbortController();
		artist = undefined; metrics = undefined; tracks = undefined; rank = undefined;
		missing = false; failed = false; shown = 25;
		onartist?.(undefined);
		void api.artist(chosen, request.signal).then(async found => {
			if (request.signal.aborted) return;
			artist = found;
			onartist?.(found);
			const [stats, list, overview] = await Promise.all([
				api.artistMetrics(found.did, request.signal),
				allTracks(found.did, request.signal),
				api.statsOverview('all', request.signal).catch(() => undefined)
			]);
			if (request.signal.aborted) return;
			metrics = stats;
			tracks = [...list].sort((a, b) => b.metrics.play_count - a.metrics.play_count);
			if (overview) {
				const at = overview.artists.findIndex(entry => entry.did === found.did);
				rank = at >= 0 ? at + 1 : undefined;
				artistCount = overview.artists.length;
			}
		}, error => {
			if (request.signal.aborted) return;
			if (error?.status === 404 || error?.status === 400) missing = true; else failed = true;
		}).catch(() => { if (!request.signal.aborted) failed = true; });
		void loadAtlas().then(value => { if (!request.signal.aborted) atlas = value; }, () => {});
		return () => request.abort();
	});

	// the range only changes who liked and added what
	$effect(() => {
		peopleRetry;
		const did = artist?.did;
		const chosen = range;
		if (!did) return;
		const request = new AbortController();
		peopleFailed = false;
		void api.statsPeople(chosen, did, request.signal).then(value => { if (!request.signal.aborted) people = value; },
			() => { if (!request.signal.aborted) peopleFailed = true; });
		return () => request.abort();
	});

	const name = $derived(artist ? artist.display_name || artist.handle : '');
	const mine = $derived(atlas && artist ? artistSounds(atlas, artist.handle) : undefined);
</script>

{#if artist?.avatar_url}<ImmersiveWash src={artist.avatar_url} />{/if}

{#if missing}
	<p role="alert" class="state">couldn’t find that artist on plyr.fm.</p>
	<a class="text-button" href={resolve('/stats')}>back to stats for everyone</a>
{:else if failed}
	<p role="alert" class="state">couldn’t load this artist’s stats.</p>
	<button type="button" class="text-button" onclick={() => { retry += 1; }}>try again</button>
{:else if !artist || !metrics || !tracks}
	<Loading inline label="loading artist stats" />
{:else}
	{#if people}
	{#key people.range}<PeopleView {people} span={rangeSpan(people.range)} artist={name} busy={people.range !== range}>
		{#snippet quiet()}
			<span><b>{metrics!.totals.tracks.toLocaleString()}</b> {metrics!.totals.tracks === 1 ? 'track' : 'tracks'}</span>
			<span><b>{metrics!.totals.plays.toLocaleString()}</b> plays all time{#if rank === 1}, the most of any artist{:else if rank && artistCount}, #{rank} of {artistCount.toLocaleString()} artists{/if}</span>
		{/snippet}
	</PeopleView>{/key}
	{:else if peopleFailed}
		<p role="alert" class="state">couldn’t load who liked and added {name}.</p>
		<button type="button" class="text-button" onclick={() => { peopleRetry += 1; }}>try again</button>
	{:else}
		<Loading inline label="loading artist stats" />
	{/if}

	{#if mine?.sounds.length}
		<section class="block" aria-labelledby="artist-sounds-title">
			<div class="section-head"><h2 id="artist-sounds-title">where {name} fits</h2><span>the sounds their tracks land in · <a href={resolve('/(app)/atlas')}>sound map</a></span></div>
			<ol class="fits">
				{#each mine.sounds as sound (sound.id)}
					<li>
						<div class="sound"><b class="truncate">{sound.label}</b><span>{sound.tracks} {sound.tracks === 1 ? 'track' : 'tracks'} · {sound.plays.toLocaleString()} {sound.plays === 1 ? 'play' : 'plays'}</span></div>
						<span class="meter" aria-hidden="true"><i style:width="{(100 * sound.plays) / Math.max(1, mine.sounds[0].plays)}%"></i></span>
						<span class="standing" class:lead={sound.rank === 1}>{sound.rank === 1 ? 'the most played artist here' : `#${sound.rank} most played artist here`}</span>
					</li>
				{/each}
			</ol>
			{#if mine.mapped < tracks.length}
				<p class="note">{(tracks.length - mine.mapped).toLocaleString()} of {name}’s {tracks.length.toLocaleString()} tracks {tracks.length - mine.mapped === 1 ? 'isn’t' : 'aren’t'} in a sound yet.</p>
			{/if}
		</section>
	{/if}

	<section class="block" aria-labelledby="artist-tracks-title">
		<div class="section-head"><h2 id="artist-tracks-title">every track</h2><span>{tracks.length.toLocaleString()} {tracks.length === 1 ? 'track' : 'tracks'} · by plays · all time</span></div>
		{#if tracks.length}
			<ol class="list">
				{#each tracks.slice(0, shown) as track, index (track.id)}
					<RankedTrack {track} rank={index + 1} plays={track.metrics.play_count} max={Math.max(1, tracks[0].metrics.play_count)} collection={tracks}
						showArtist={false} sound={mine?.byTrackId.get(track.id)} />
				{/each}
			</ol>
			<LoadMore cursor={shown < tracks.length} label="tracks" load={() => { shown += 25; }} />
		{:else}
			<p class="state">no tracks yet.</p>
		{/if}
	</section>
{/if}

<style>
	.block { margin-top: 3.5rem; }
	.section-head { display: flex; flex-wrap: wrap; justify-content: space-between; align-items: baseline; gap: 0.25rem 1rem; padding-bottom: 0.6rem; border-bottom: 2px solid var(--text); }
	.section-head h2 { font-size: 1.45rem; letter-spacing: -0.02em; }
	.section-head span { color: var(--faint); font-size: var(--t-13-6); }
	.section-head a { color: var(--accent); }
	.fits { list-style: none; margin: 0; padding: 0; }
	.fits li { display: grid; grid-template-columns: minmax(12rem, 18rem) minmax(0, 1fr) 14rem; gap: 1.25rem; align-items: center; padding-block: 0.7rem; border-bottom: 1px solid var(--line); }
	.sound { display: grid; min-width: 0; }
	.sound b { font-size: var(--t-15-5); }
	.sound span { color: var(--faint); font-size: var(--t-13-6); }
	.meter { display: block; height: 6px; background: color-mix(in srgb, var(--text) 8%, transparent); }
	.meter i { display: block; height: 100%; background: var(--accent); }
	.standing { color: var(--muted); font-size: var(--t-14); }
	.standing.lead { color: var(--accent); font-weight: 700; }
	.note { color: var(--faint); font-size: var(--t-13-6); margin: 0.75rem 0 0; }
	.list { list-style: none; margin: 0; padding: 0; }
	.list > :global(li) { border-bottom: 1px solid var(--line); }
	@media (max-width: 720px) {
		.fits li { grid-template-columns: minmax(0, 1fr); gap: 0.4rem; }
		.standing { font-size: var(--t-13-6); }
		.block { margin-top: 2.5rem; }
	}
</style>
