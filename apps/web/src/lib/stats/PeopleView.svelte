<script lang="ts">
	/** Who liked what and who put what in playlists, for everyone or one artist: the two big numbers, the bars with
	 *  covers perched on the busy ones, who did what on the picked bar, the most liked and most added tracks, the
	 *  people behind them and the newest playlists. */
	import type { Snippet } from 'svelte';
	import type { StatsPeople } from '@plyr/next-core/api';
	import Artwork from '$lib/ui/Artwork.svelte';
	import PeopleChart from './PeopleChart.svelte';
	import { busiestBar, countsAs, leftOut } from '@plyr/next-core/stats-people';
	import { barDetail } from './ranges';
	import { count, person, playlist, trackInfo } from './people';

	let { people, plays, span, artist, busy = false, quiet }: {
		people: StatsPeople;
		/** plays per bar, drawn as a faint line */
		plays?: number[];
		span: { phrase: string; short: string };
		/** the artist's name when this is one artist's view */
		artist?: string;
		/** the next range is loading: this one stays, dimmed */
		busy?: boolean;
		quiet?: Snippet;
	} = $props();

	const busiest = $derived(busiestBar(people.series));
	const over = $derived(leftOut(people));
	let picked = $state<number>();
	const selected = $derived(picked ?? busiest);
	const bars = $derived(people.series.map(entry => ({ start: entry.start, likes: entry.likes, adds: entry.adds, cover: entry.top ? people.track_info[entry.top]?.image ?? undefined : undefined })));
	const day = $derived(selected !== undefined ? people.series[selected] : undefined);
	const listsOf = (uris: string[]) => uris.map(uri => playlist(people, uri));

	/** each track's playlists, for the artist view's one list of tracks */
	const addedBy = $derived(new Map(people.added_tracks.map(entry => [entry.uri, entry])));
	const artistTracks = $derived.by(() => {
		const seen = new Set(people.tracks.map(entry => entry.uri));
		return [
			...people.tracks.map(entry => ({ uri: entry.uri, likes: entry.likes, likers: entry.likers, lists: addedBy.get(entry.uri)?.list_uris ?? [] })),
			...people.added_tracks.filter(entry => !seen.has(entry.uri)).map(entry => ({ uri: entry.uri, likes: 0, likers: [] as string[], lists: entry.list_uris }))
		];
	});
</script>

<div class="view fit" class:busy aria-busy={busy}>
<section class="hero" aria-label="likes and playlist adds">
	<div class="fig like">
		<p class="big" aria-live="polite">{people.likes.toLocaleString()}</p>
		<p class="what">{people.likes === 1 ? 'like' : 'likes'}<span>{people.likers ? `from ${count(people.likers, ['person', 'people'])}` : span.phrase}</span></p>
	</div>
	<div class="fig add">
		<p class="big">{people.added.toLocaleString()}</p>
		<p class="what">added to {people.lists === 1 ? 'a playlist' : 'playlists'}<span>{#if artist}{people.lists ? `${count(people.lists, ['playlist', 'playlists'])} by ${count(people.adders, ['person', 'people'])}` : span.phrase}{:else}{count(people.new_playlists, ['new playlist', 'new playlists'])}{/if}</span></p>
	</div>
</section>
{#if quiet}<p class="quiet">{@render quiet()}</p>{/if}
{#if over}<p class="over">{over}</p>{/if}

<section class="time" aria-label="likes and playlist adds over time">
	<PeopleChart {bars} hours={people.bucket_hours} {plays} label={`likes and playlist adds ${span.phrase}`} bind:selected={() => selected, value => { picked = value; }} />
	<p class="legend"><span><i class="swatch like"></i>likes</span><span><i class="swatch add"></i>added to a playlist</span>{#if plays}<span><i class="stroke"></i>plays</span>{/if}</p>

	{#if day}
		<div class="day">
			<h3>{barDetail(day.start, people.bucket_hours).toLowerCase()} <span>{[day.likes ? count(day.likes, ['like', 'likes']) : '', day.adds ? `${day.adds.toLocaleString()} added` : ''].filter(Boolean).join(' · ') || 'nothing'}</span></h3>
			{#if day.people.length}
				<ul class="day-rows">
					{#each day.people as entry (entry.did)}
						{@const who = person(people, entry.did)}
						{@const lists = listsOf(entry.lists.map(list => list.uri))}
						<li>
							<a class="avatar" href={who.href} tabindex="-1" aria-hidden="true"><Artwork src={who.avatar} fallbackIcon="user" /></a>
							<p>
								<a class="who" href={who.href}>{who.name}</a>
								{#if entry.likes}liked {entry.likes === 1 ? 'a track' : `${entry.likes.toLocaleString()} tracks`}<span class="counts">{countsAs(entry.likes, entry.counted_likes)}</span>{/if}{#if entry.likes && entry.adds}, {/if}
								{#if entry.adds}added {entry.adds === 1 ? (entry.likes ? 'one' : 'a track') : `${entry.adds.toLocaleString()}${entry.likes ? '' : ' tracks'}`}<span class="counts">{countsAs(entry.adds, entry.counted_adds)}</span> to <a class="list" href={lists[0].href}>{lists[0].name}</a>{#if lists.length > 1}{` and ${count(lists.length - 1, ['other playlist', 'other playlists'])}`}{/if}{/if}
							</p>
							<span class="strip">
								{#each [...entry.liked, ...entry.added].filter((uri, index, all) => all.indexOf(uri) === index).slice(0, 5) as uri (uri)}
									{@const info = trackInfo(people, uri)}
									<a class="cover" href={info.href} title={info.title} aria-label={info.artist ? `${info.title} by ${info.artist}` : info.title}><Artwork src={info.image} /></a>
								{/each}
							</span>
						</li>
					{/each}
				</ul>
			{:else}
				<p class="state">no likes or playlist adds here.</p>
			{/if}
		</div>
	{/if}
</section>

<div class="columns" class:two={artist}>
	{#if artist}
		<section aria-labelledby="liked-title">
			<div class="section-head"><h2 id="liked-title">tracks</h2><span>by likes · {span.short}</span></div>
			{#if artistTracks.length}
				<ol class="list">
					{#each artistTracks as entry (entry.uri)}
						{@const info = trackInfo(people, entry.uri)}
						{@const lists = listsOf(entry.lists)}
						<li class="row">
							<a class="cover" href={info.href} tabindex="-1" aria-hidden="true"><Artwork src={info.image} /></a>
							<span class="name"><a class="truncate title" href={info.href}>{info.title}</a>
								{#if lists.length}<small class="truncate">in {#each lists as list, index (list.uri)}{index ? ', ' : ''}<a class="list" href={list.href}>{list.name}</a>{/each}</small>{/if}</span>
							<span class="count like">{@render faces(entry.likers.slice(0, 4))}{#if entry.likes}<b>{entry.likes.toLocaleString()}</b>{/if}</span>
						</li>
					{/each}
				</ol>
			{:else}<p class="state">no likes or playlist adds {span.phrase}.</p>{/if}
		</section>
	{:else}
		<section aria-labelledby="liked-title">
			<div class="section-head"><h2 id="liked-title">most liked</h2><span>{span.short}</span></div>
			{#if people.tracks.length}
				<ol class="list">
					{#each people.tracks.slice(0, 8) as entry (entry.uri)}
						{@const info = trackInfo(people, entry.uri)}
						<li class="row">
							<a class="cover" href={info.href} tabindex="-1" aria-hidden="true"><Artwork src={info.image} /></a>
							<span class="name"><a class="truncate title" href={info.href}>{info.title}</a><small class="truncate">{info.artist}</small></span>
							<span class="count like">{@render faces(entry.likers.slice(0, 4))}<b>{entry.likes.toLocaleString()}</b></span>
						</li>
					{/each}
				</ol>
			{:else}<p class="state">no likes {span.phrase}.</p>{/if}
		</section>
		<section aria-labelledby="added-title">
			<div class="section-head"><h2 id="added-title">in playlists</h2><span>{span.short}</span></div>
			{#if people.added_tracks.length}
				<ol class="list">
					{#each people.added_tracks.slice(0, 8) as entry (entry.uri)}
						{@const info = trackInfo(people, entry.uri)}
						{@const lists = listsOf(entry.list_uris)}
						<li class="row">
							<a class="cover" href={info.href} tabindex="-1" aria-hidden="true"><Artwork src={info.image} /></a>
							<span class="name"><a class="truncate title" href={info.href}>{info.title}</a>
								<small class="truncate">{info.artist}{info.artist ? ' · ' : ''}{#each lists as list, index (list.uri)}{index ? ', ' : ''}<a class="list" href={list.href}>{list.name}</a>{/each}</small></span>
							<span class="count add"><b>{entry.lists.toLocaleString()}</b></span>
						</li>
					{/each}
				</ol>
			{:else}<p class="state">nothing added to playlists {span.phrase}.</p>{/if}
		</section>
	{/if}
	<section aria-labelledby="people-title">
		<div class="section-head"><h2 id="people-title">people</h2><span>{artist ? `who liked or added ${artist}` : 'most active'}</span></div>
		{#if people.people.length}
			<ol class="list">
				{#each people.people.slice(0, 8) as entry (entry.did)}
					{@const who = person(people, entry.did)}
					{@const made = listsOf(entry.made)}
					<li class="row person">
						<a class="avatar" href={who.href} tabindex="-1" aria-hidden="true"><Artwork src={who.avatar} fallbackIcon="user" /></a>
						<span class="name"><a class="truncate title" href={who.href}>{who.name}</a>
							{#if made.length}<small class="truncate">made {#each made as list, index (list.uri)}{index ? ', ' : ''}<a class="list" href={list.href}>{list.name}</a>{/each}</small>
							{:else if entry.liked.length}<span class="strip small">{#each entry.liked as uri (uri)}{@const info = trackInfo(people, uri)}<a class="cover" href={info.href} title={info.title} aria-label={info.artist ? `${info.title} by ${info.artist}` : info.title}><Artwork src={info.image} /></a>{/each}</span>{/if}</span>
						<span class="count tallies">
							{#if entry.likes}<b class="like" title={count(entry.likes, ['like', 'likes'])}>{entry.likes.toLocaleString()}</b>{/if}
							{#if entry.adds}<b class="add" title={`${entry.adds.toLocaleString()} added to playlists`}>{entry.adds.toLocaleString()}</b>{/if}
						</span>
					</li>
				{/each}
			</ol>
		{:else}<p class="state">no one yet {span.phrase}.</p>{/if}
	</section>
</div>

{#if people.playlists.length}
	<section class="block" aria-labelledby="playlists-title">
		<div class="section-head"><h2 id="playlists-title">{artist ? `new playlists with ${artist}` : 'new playlists'}</h2><span>{people.new_playlists.toLocaleString()} {span.phrase}</span></div>
		<ul class="shelf">
			{#each people.playlists as entry (entry.uri)}
				{@const list = playlist(people, entry.uri)}
				{@const who = person(people, entry.did)}
				<li>
					<a class="shelf-cover" href={list.href} tabindex="-1" aria-hidden="true"><Artwork src={trackInfo(people, entry.cover).image} /></a>
					<a class="truncate title" href={list.href}>{list.name}</a>
					<a class="by truncate" href={who.href}><span class="avatar tiny"><Artwork src={who.avatar} fallbackIcon="user" /></span>{who.name}</a>
					<small>{count(entry.tracks, ['track', 'tracks'])} · {new Date(entry.created).toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' }).toLowerCase()}</small>
				</li>
			{/each}
		</ul>
	</section>
{/if}

</div>

{#snippet faces(dids: string[])}
	<span class="faces" aria-hidden="true">{#each dids as did (did)}<span class="avatar face"><Artwork src={person(people, did).avatar} fallbackIcon="user" /></span>{/each}</span>
{/snippet}

<style>
	.view { transition: opacity var(--fade-quick); }
	.busy { opacity: 0.55; pointer-events: none; }
	.hero { display: flex; flex-wrap: wrap; align-items: flex-end; gap: 0.75rem 3.5rem; }
	.fig { display: flex; align-items: baseline; gap: 0.9rem; }
	.big { margin: 0; font-size: clamp(4rem, 8vw, 6.4rem); font-weight: 800; line-height: 0.85; letter-spacing: -0.05em; font-variant-numeric: tabular-nums; }
	.like .big, .count.like b, b.like { color: var(--accent); }
	.add .big, .count.add b, b.add { color: var(--add); }
	.what { margin: 0; display: grid; font-size: clamp(1.2rem, 1.8vw, 1.45rem); font-weight: 700; line-height: 1.15; }
	.what span { color: var(--muted); font-weight: 400; font-size: var(--t-16-8); }
	.quiet { display: flex; flex-wrap: wrap; gap: 0.25rem 1.4rem; margin: 1.25rem 0 0; color: var(--faint); font-size: var(--t-16); }
	.quiet :global(b) { color: var(--text); font-size: var(--t-18-4); }
	.over { margin: 0.35rem 0 0; color: var(--faint); font-size: var(--t-15); }
	.counts { color: var(--faint); }
	.time { margin-top: 2rem; }
	.legend { display: flex; flex-wrap: wrap; gap: 0.3rem 1.2rem; margin: 0.6rem 0 0; color: var(--faint); font-size: var(--t-12-8); }
	.legend span { display: inline-flex; align-items: center; gap: 0.4rem; }
	.swatch { width: 0.6rem; height: 0.6rem; border-radius: 2px; }
	.swatch.like { background: var(--accent); }
	.swatch.add { background: var(--add); }
	.stroke { width: 1rem; height: 2px; background: var(--text); opacity: 0.3; }
	.day { margin-top: 1.4rem; padding-top: 0.75rem; border-top: 2px solid var(--text); }
	.day h3 { margin: 0 0 0.3rem; font-size: var(--t-18); display: flex; flex-wrap: wrap; gap: 0.2rem 0.9rem; align-items: baseline; }
	.day h3 span { color: var(--faint); font-weight: 400; font-size: var(--t-15); }
	.day-rows { list-style: none; margin: 0; padding: 0; display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 0 2.25rem; }
	.day-rows li { display: grid; grid-template-columns: 2.1rem minmax(0, 1fr) auto; gap: 0.65rem; align-items: center; padding-block: 0.55rem; border-bottom: 1px solid var(--line); }
	.day-rows p { margin: 0; font-size: var(--t-15); min-width: 0; }
	.who { color: var(--text); font-weight: 700; }
	.list { color: var(--add); }
	.who:hover, .title:hover { color: var(--accent); }
	.list:hover { text-decoration: underline; }
	.avatar { display: block; border-radius: 50%; overflow: hidden; width: 2.1rem; }
	.strip { display: flex; gap: 0.25rem; }
	.strip .cover { width: 1.65rem; border-radius: 3px; overflow: hidden; display: block; flex: none; }
	.strip.small .cover { width: 1.25rem; }
	.columns { display: grid; grid-template-columns: minmax(0, 1.1fr) minmax(0, 1fr) minmax(0, 1fr); gap: 2.75rem; margin-top: 3.25rem; }
	.columns.two { grid-template-columns: minmax(0, 1.4fr) minmax(0, 1fr); }
	.section-head { display: flex; flex-wrap: wrap; justify-content: space-between; align-items: baseline; gap: 0.25rem 1rem; padding-bottom: 0.6rem; border-bottom: 2px solid var(--text); }
	.section-head h2 { font-size: 1.45rem; letter-spacing: -0.02em; }
	.section-head span { color: var(--faint); font-size: var(--t-13-6); }
	ol.list { list-style: none; margin: 0; padding: 0; }
	.row { display: grid; grid-template-columns: 2.75rem minmax(0, 1fr) auto; gap: 0.7rem; align-items: center; padding-block: 0.55rem; border-bottom: 1px solid var(--line); }
	.row.person { grid-template-columns: 2.4rem minmax(0, 1fr) auto; }
	.row .avatar { width: 2.4rem; }
	.row > .cover { display: block; border-radius: 0.25rem; overflow: hidden; }
	.name { display: grid; gap: 0.2rem; min-width: 0; justify-items: start; }
	.title { color: var(--text); font-weight: 700; font-size: var(--t-15); max-width: 100%; }
	.name small { color: var(--faint); font-size: var(--t-13-6); max-width: 100%; }
	.count { display: flex; align-items: center; gap: 0.5rem; font-variant-numeric: tabular-nums; }
	.count b { font-size: var(--t-16); min-width: 1.2em; text-align: right; }
	.tallies { display: grid; justify-items: end; gap: 0; }
	.faces { display: flex; }
	.face { width: 1.5rem; margin-left: -0.45rem; box-shadow: 0 0 0 2px var(--bg); }
	.face:first-child { margin-left: 0; }
	.state { color: var(--faint); }
	.block { margin-top: 3.25rem; }
	.shelf { list-style: none; margin: 0; padding: 1rem 0 0.25rem; display: grid; grid-auto-flow: column; grid-auto-columns: 9.5rem; gap: 1.1rem; overflow-x: auto; scrollbar-width: none; }
	.shelf li { display: grid; gap: 0.2rem; min-width: 0; }
	.shelf-cover { display: block; border-radius: 0.35rem; overflow: hidden; margin-bottom: 0.3rem; }
	.by { display: flex; align-items: center; gap: 0.35rem; color: var(--faint); font-size: var(--t-13-6); }
	.tiny { width: 1.1rem; flex: none; }
	.shelf small { color: var(--faint); font-size: var(--t-12-8); }
	@container page (max-width: 51rem) {
		.day-rows { grid-template-columns: minmax(0, 1fr); }
		.columns { grid-template-columns: minmax(0, 1fr) minmax(0, 1fr); }
		.columns:not(.two) section:last-child { grid-column: 1 / -1; }
	}
	@container page (max-width: 44rem) {
		.hero { gap: 1.1rem; }
		.big { font-size: 3.6rem; }
		.quiet { font-size: var(--t-14); gap: 0.15rem 0.9rem; }
		.quiet :global(b) { font-size: var(--t-16); }
		.columns, .columns.two { grid-template-columns: minmax(0, 1fr); }
		.day-rows .strip .cover:nth-child(n + 4), .face:nth-child(n + 3) { display: none; }
		.columns { gap: 2.25rem; margin-top: 2.5rem; }
		.block { margin-top: 2.5rem; }
		.shelf { grid-auto-columns: 8rem; gap: 0.85rem; }
	}
	@container page (max-width: 18rem) { .day-rows .strip { display: none; } }
</style>
