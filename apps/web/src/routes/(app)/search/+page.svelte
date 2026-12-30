<script lang="ts">
	import { RECENT_SEARCHES_KEY, matchingTags as tagsMatching, readRecentSearches, rememberSearch } from '@plyr/next-core/search/explore';
	import { onMount, tick } from 'svelte';
	import { browser } from '$app/environment';
	import { goto } from '$app/navigation';
	import { page } from '$app/state';
	import { resolve } from '$app/paths';
	import type { SearchHit } from '@plyr/next-core/api';
	import { pressLabel, tracksContext } from '@plyr/next-core/play-context';
	import { sayFailure } from '@plyr/next-core/plain-error';
	import { api } from '$lib/api';
	import { contextPress } from '$lib/play-control.svelte';
	import { player } from '$lib/player.svelte';
	import { toast } from '$lib/toast.svelte';
	import { kept, reads, searchKey } from '$lib/session-reads';
	import { trackHref } from '$lib/tracks';
	import Icon from '$lib/ui/Icon.svelte';
	import Artwork from '$lib/ui/Artwork.svelte';
	import SearchExplore from '$lib/search/SearchExplore.svelte';
	import LoadFailed from '$lib/ui/LoadFailed.svelte';
	import Loading from '$lib/ui/Loading.svelte';
	import type { PageProps, Snapshot } from './$types';
	import PageTitle from '$lib/ui/PageTitle.svelte';

	let { data }: PageProps = $props();
	let query = $derived(data.query);
	let input: HTMLInputElement;
	// on a phone the keyboard would cover what there is to browse, so it waits for a tap
	const typeAtOnce = browser && matchMedia('(min-width: 721px)').matches;
	let list = $state<HTMLUListElement>();
	let recent = $state<string[]>([]);
	let browseTags = $state.raw<{ name: string; track_count: number }[]>(reads.tags.peek('100') ?? []);
	onMount(() => {
		let live = true;
		const show = (data: typeof browseTags) => { if (live) browseTags = data; };
		void kept(reads.tags, '100', show).then(show, () => {});
		return () => { live = false; };
	});
	let renewed = $state.raw<{ source: typeof data.results; value: SearchHit[] }>();
	const results = $derived(renewed?.source === data.results ? renewed.value : data.results);
	$effect(() => {
		if (!data.stale || data.results instanceof Promise) return;
		const source = data.results;
		void reads.search.load(searchKey(data.query, data.type)).then(value => { renewed = { source, value }; }, () => {});
	});
	// what was typed but not submitted isn't in the address, so it is kept with the page
	export const snapshot: Snapshot<{ query: string; y: number }> = {
		capture: () => ({ query, y: window.scrollY }),
		restore: saved => {
			if (saved.query === data.query) return;
			query = saved.query;
			void tick().then(() => window.scrollTo(0, saved.y));
		}
	};
	const filters = [[undefined, 'all'], ['track', 'tracks'], ['artist', 'artists'], ['album', 'albums'], ['playlist', 'playlists']] as const;
	const type = $derived(data.type);
	const resultIcons = { track: 'music', artist: 'user', album: 'library', playlist: 'queue' } as const;

	onMount(() => {
		try { recent = readRecentSearches(localStorage.getItem(RECENT_SEARCHES_KEY)); } catch {}
	});

	function saveRecent(entries: string[]) {
		recent = entries;
		try { localStorage.setItem(RECENT_SEARCHES_KEY, JSON.stringify(entries)); } catch {}
	}

	function clearRecent() {
		saveRecent([]);
		input.focus();
	}

	function rememberQuery(query: string) {
		if (query.length < 2) return;
		saveRecent(rememberSearch(recent, query));
	}

	function searchHref(query: string, kind?: SearchHit['type']) {
		return resolve('/search') + (query ? '?' + new URLSearchParams({ q: query, ...(kind ? { type: kind } : {}) }) : '');
	}
	type Preview = { query: string; type?: SearchHit['type'] } & ({ results: SearchHit[] } | { error: true });
	let preview = $state.raw<Preview>();
	const term = $derived(query.trim());
	const length = $derived([...term].length);
	const matchingTags = $derived(tagsMatching(browseTags, term));
	const matching = $derived(preview?.query === term && preview.type === type ? preview : undefined);
	// the last suggestions stay up until the next ones are in, so the list doesn't blink with every letter
	const holding = $derived(preview && 'results' in preview && preview.type === type ? preview.results.slice(0, 8) : []);
	const suggestionCount = $derived(matching && 'results' in matching ? Math.min(matching.results.length, 8) : 0);

	let again = $state(0);
	$effect(() => {
		again;
		const value = term;
		const kind = type;
		if (length < 2) { preview = undefined; return; }
		if (value === data.query) return;
		const key = searchKey(value, kind), last = reads.search.fresh(key) && reads.search.peek(key);
		if (last) { preview = { query: value, type: kind, results: last }; return; }
		const request = new AbortController();
		const timer = setTimeout(() => {
			void reads.search.load(key).then(
				results => { if (!request.signal.aborted) preview = { query: value, type: kind, results }; },
				() => { if (!request.signal.aborted) preview = { query: value, type: kind, error: true }; }
			);
		}, 180);
		return () => { clearTimeout(timer); request.abort(); };
	});

	let adding = $state<string>();
	/** In a jam a song goes straight from the results to everyone's queue. */
	async function addToJam(hit: SearchHit) {
		if (adding) return;
		adding = hit.id;
		try { player.play(await api.track(hit.id)); }
		catch (failure) { toast.error(sayFailure(failure, 'couldn’t add this. try again.')); }
		finally { adding = undefined; }
	}

	function resultPath(result: SearchHit) {
		const { id } = result;
		switch (result.type) {
			case 'artist': return resolve('/(app)/u/[actor]', { actor: id });
			case 'track': return trackHref(result);
			case 'album': return resolve('/(app)/album/[id]', { id });
			case 'playlist': return resolve('/(app)/playlist/[id]', { id });
		}
	}

	function moveFocus(event: KeyboardEvent, index: number) {
		if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return;
		const links = list?.querySelectorAll('a');
		if (!links?.length) return;
		event.preventDefault();
		const next = event.key === 'ArrowDown' ? index + 1 : index < 0 ? links.length - 1 : index - 1;
		if (next < 0) input.focus();
		else links[next]?.focus();
	}

	function submitSearch(value: string) {
		if ([...value].length === 1) { input.focus(); return; }
		rememberQuery(value);
		const url = new URL(searchHref(value, type), page.url);
		const shortcutSearch = page.state.shortcutSearch;
		const retry = !!value && url.href === page.url.href;
		void goto(url, {
			replaceState: shortcutSearch || retry,
			keepFocus: retry,
			noScroll: retry,
			invalidate: retry ? ['plyr:catalog-search'] : undefined,
			state: { shortcutSearch }
		});
	}

	function selectRecent(event: MouseEvent, value: string) {
		if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
		event.preventDefault();
		submitSearch(value);
	}
</script>

{#snippet hits(results: SearchHit[], suggestions: boolean)}
	{#if results.length}
		<ul bind:this={list} aria-label={suggestions ? 'search suggestions' : 'search results'}>
			{#each results as result, index (`${result.type}/${result.id}`)}
				<li>
					<a href={resultPath(result)} onclick={() => rememberQuery(term)} onkeydown={event => moveFocus(event, index)}>
						<span class="result-art" class:avatar={result.type === 'artist'}><Artwork src={result.image_url ?? undefined} fallbackIcon={resultIcons[result.type]} /></span>
						<span class="result-name">
							<strong>{result.title}</strong>
							<span class="subtle">{result.type === 'artist' ? '@' + result.owner.handle : result.owner.display_name || result.owner.handle}</span>
						</span>
						{#if result.type !== 'track' || !player.jam}<span class="result-type">{result.type}</span>{/if}
					</a>
					{#if result.type === 'track' && player.jam}
						{@const does = contextPress(tracksContext([result]))}
						{#if does === 'add' || does === 'added'}<button class="icon-button to-jam" class:added={does === 'added'} type="button" disabled={adding === result.id} aria-label={pressLabel(does, result.title)} onclick={() => void addToJam(result)}><Icon name={does === 'added' ? 'done' : 'add'} size={20} /></button>{/if}
					{/if}
				</li>
			{/each}
		</ul>
	{:else if !matchingTags.length}
		<p class="state" role="status">no results for “{term}”.</p>
	{/if}
{/snippet}

<PageTitle name="search" />

<section class="page-content search-page">
	<h1>search</h1>
	<form action="/search" onsubmit={event => { event.preventDefault(); submitSearch(term); }}>
		<label class="field">
			<Icon name="search" size={18} />
			<!-- svelte-ignore a11y_autofocus -->
			<input id="search-query" autofocus={typeAtOnce && !data.query} aria-label="Search tracks, artists, albums and playlists" type="search" name="q" enterkeyhint="search"
				bind:this={input} bind:value={query} autocomplete="off" maxlength="100" placeholder="tracks, artists, albums and playlists"
				onkeydown={event => moveFocus(event, -1)} />
			{#if query}<button class="erase" type="button" aria-label="clear search" onclick={() => {
				query = '';
				input.focus();
				if (data.query) void goto(resolve('/search'), { replaceState: true, keepFocus: true, noScroll: true, state: { shortcutSearch: page.state.shortcutSearch } });
			}}><Icon name="remove" size={16} /></button>
			{:else}<kbd aria-hidden="true">/</kbd>{/if}
		</label>
	</form>
	{#if length >= 2}
		<nav class="result-types" aria-label="Result types">
			{#each filters as [kind, label] (label)}
				<a href={searchHref(term, kind)} aria-current={type === kind ? 'page' : undefined}
					onclick={event => {
						if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
						event.preventDefault();
						rememberQuery(term);
						void goto(searchHref(term, kind), { replaceState: true, keepFocus: true, noScroll: true, state: { shortcutSearch: page.state.shortcutSearch } });
					}}>{label}</a>
			{/each}
		</nav>
	{/if}
	<p class="announcer" role="status">{#if suggestionCount}{suggestionCount} {suggestionCount === 1 ? 'suggestion' : 'suggestions'}{/if}</p>
	{#if length < 2}
		{#if length === 1}<p class="subtle" role="status">type at least two characters to search.</p>{/if}
		<SearchExplore {recent} {searchHref} {selectRecent} clear={clearRecent} />
	{:else if term === data.query}
		{#await results}
			{#if holding.length}{@render hits(holding, true)}{:else}<Loading label="searching" />{/if}
		{:then results}
			{@render hits(results, false)}
		{:catch}<LoadFailed message="could not search." retry={() => submitSearch(term)} />{/await}
	{:else if matching}
		{#if 'error' in matching}
			<LoadFailed message="could not search." retry={() => { again++; }} />
		{:else}
			{@render hits(matching.results.slice(0, 8), true)}
		{/if}
	{:else if holding.length}
		{@render hits(holding, true)}
	{:else}
		<Loading label="searching" />
	{/if}
	{#if matchingTags.length}
			<nav class="search-tags" aria-label="Matching tags" data-testid="search-tags">
				<h2>tags</h2>
				{#each matchingTags as tag (tag.name)}
					<a class="tag-pill" href={resolve('/(app)/tag/[name]', { name: tag.name })}>{tag.name} <small>{tag.track_count}</small></a>
				{/each}
			</nav>
	{/if}
</section>

<style>
	.result-types { display: flex; gap: 0.25rem; overflow-x: auto; scrollbar-width: none; margin-block-end: 0.5rem; }
	.result-types a { flex: none; display: inline-grid; place-items: center; min-width: 2.75rem; min-height: 2.75rem; padding-inline: 0.75rem; border-radius: 2rem; color: var(--muted); font-size: var(--t-14); }
	.result-types a:hover { background: var(--hover); text-decoration: none; }
	.result-types a[aria-current] { text-decoration: none; }
	.result-types a[aria-current='page'] { background: var(--surface); color: var(--text); font-weight: 700; border: 1px solid var(--line); }
	.search-tags { display: flex; flex-wrap: wrap; align-items: center; gap: 0.5rem; margin-block-start: 1rem; }
	.search-tags h2 { flex-basis: 100%; font-size: var(--t-16); }
	.search-tags a { display: inline-flex; align-items: center; gap: 0.3rem; min-height: 2.75rem; border: 1px solid var(--line); border-radius: 2rem; padding-inline: 0.7rem; }
	.search-tags small { color: var(--muted); }
	@media (hover: hover) { .search-tags a:hover { background: var(--hover); } }
	.search-page { max-width: 118rem; }
	form { margin: 0.75rem 0; }
	.field { display: flex; align-items: center; gap: 0.6rem; min-height: 3rem; padding: 0 0.5rem 0 0.9rem; border: 1px solid var(--line); border-radius: 0.75rem; background: var(--surface); color: var(--muted); cursor: text; }
	.field:focus-within { border-color: var(--accent); box-shadow: 0 0 0 3px color-mix(in srgb, var(--accent) 22%, transparent); }
	input { flex: 1; min-width: 0; border: 0; background: none; color: var(--text); outline: none; padding: 0.6rem 0; }
	input:focus-visible { outline: none; }
	input::-webkit-search-cancel-button { display: none; }
	kbd { font-family: inherit; font-size: var(--t-12); border: 1px solid var(--line); border-radius: 0.3rem; padding: 0 0.4rem; margin-inline-end: 0.35rem; }
	@media (hover: none), (max-width: 720px) { kbd { display: none; } }
	.erase { display: grid; place-items: center; width: 2.25rem; height: 2.25rem; border: 0; border-radius: 50%; background: none; color: var(--muted); }
	.erase:hover { background: var(--hover); color: var(--text); }
	.announcer { position: absolute; width: 1px; height: 1px; overflow: hidden; clip-path: inset(50%); }
	ul { list-style: none; margin: 0; padding: 0; }
	li { display: flex; align-items: center; border-bottom: 1px solid var(--line); }
	.to-jam { flex: none; }
	.to-jam.added { color: var(--accent); }
	li a { flex: 1; min-width: 0; display: flex; align-items: center; gap: 0.75rem; min-height: 3.5rem; padding: 0.5rem 0.25rem; border-radius: 0.65rem; }
	li a:hover { background: var(--hover); text-decoration: none; }
	.result-name { flex: 1; display: grid; min-width: 0; gap: 0.12rem; overflow-wrap: anywhere; }
	.result-name strong { display: -webkit-box; overflow: hidden; -webkit-line-clamp: 2; line-clamp: 2; -webkit-box-orient: vertical; }
	.result-name .subtle, .result-type { font-size: var(--t-13-6); }
	.result-type { color: var(--muted); }
	.result-art { width: 3rem; flex: none; border-radius: 0.45rem; overflow: hidden; }
	.result-art.avatar { border-radius: 50%; }
</style>
