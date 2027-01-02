<script lang="ts">
	import { onMount, untrack } from 'svelte';
	import { resolve } from '$app/paths';
	import type { Track } from '@plyr/next-core/api';
	import { trackCover } from '@plyr/next-core/artwork';
	import { clock } from '@plyr/next-core/chapters';
	import { shortDate } from '@plyr/next-core/dates';
	import { notificationRows, personName, shortAge, type Notification, type NotificationRow } from '@plyr/next-core/notifications';
	import { trackIdFromUri } from '@plyr/next-core/record-ids';
	import { api } from '$lib/api';
	import { blocks } from '$lib/blocks.svelte';
	import { notificationClient, notifications } from '$lib/notifications.svelte';
	import AppIcon from '$lib/catalog/AppIcon.svelte';
	import Artwork from '$lib/ui/Artwork.svelte';
	import Icon from '$lib/ui/Icon.svelte';
	import LoadFailed from '$lib/ui/LoadFailed.svelte';
	import Loading from '$lib/ui/Loading.svelte';
	import LoadMore from '$lib/ui/LoadMore.svelte';

	const client = notificationClient();
	let items = $state.raw<Notification[]>();
	let cursor = $state<string>();
	let loading = $state(false);
	let failed = $state(false);
	let covers = $state.raw<Record<string, Track>>({});
	// what was new when this page opened stays marked until you leave, though opening it is what marks it read
	const fresh = new Set<string>();
	const rows = $derived(notificationRows((items ?? []).filter(item => !blocks.has(item.author.did))));
	const sections = $derived([
		{ name: 'new', rows: rows.filter(row => row.isNew) },
		{ name: 'earlier', rows: rows.filter(row => !row.isNew) }
	].filter(section => section.rows.length));

	let live = true;
	async function load(more = false) {
		if (!client || loading) return;
		loading = true;
		failed = false;
		try {
			const page = await client.list(more ? cursor : undefined);
			if (!live) return;
			for (const item of page.notifications) if (!item.isRead) fresh.add(item.uri);
			const got = page.notifications.map(item => fresh.has(item.uri) ? { ...item, isRead: false } : item);
			items = more ? [...new Map([...(items ?? []), ...got].map(item => [item.uri, item])).values()] : got;
			cursor = page.cursor;
			void loadCovers(got);
			if (!more && got.length) void notifications.seen(got[0].indexedAt);
		} catch { if (live) failed = true; }
		finally { loading = false; }
	}
	async function loadCovers(from: Notification[]) {
		const wanted = [...new Set(from.map(item => item.subject.uri))].filter(uri => !covers[uri]);
		if (!wanted.length) return;
		const found = await api.resolveTracks(wanted).catch(() => undefined);
		if (live && found) covers = { ...covers, ...Object.fromEntries(found.data.map(track => [track.record.uri, track])) };
	}
	onMount(() => { void load(); return () => { live = false; }; });
	// something new while the page is open
	let arrived = notifications.arrived;
	$effect(() => { if (notifications.arrived !== arrived) { arrived = notifications.arrived; untrack(() => void load()); } });

	const profile = (person: NotificationRow['people'][number]) => resolve('/(app)/u/[actor]', { actor: person.handle || person.did });
	const BADGE = { like: 'liked', feature: 'music', comment: 'comment' } as const;
	const DID = { like: 'liked', feature: 'featured you on', comment: 'commented on', share: 'shared' };
	const trackHref = (uri: string) => resolve('/(app)/track/[id]', { id: trackIdFromUri(uri) });
</script>

{#snippet line(row: NotificationRow)}
	{@const [first, second] = row.people}
	{@const many = row.tracks.length > 1}
	<li class:new={row.isNew} data-testid="notification">
		<span class="lead" class:pair={second}>
			{#each row.people.slice(0, 2) as person (person.did)}<a class="face" href={profile(person)} tabindex="-1" aria-hidden="true"><Artwork src={person.avatar} fallbackIcon="user" /></a>{/each}
			{#if row.app}<AppIcon app={row.app} />{:else if row.reason !== 'share'}<span class="why"><Icon name={BADGE[row.reason]} size={11} own /></span>{/if}
		</span>
		<div class="words"><p>
			<a class="name" href={profile(first)}>{personName(first)}</a>{#if row.people.length === 2}{' and '}<a class="name" href={profile(second)}>{personName(second)}</a>{:else if second}{` and ${row.people.length - 1} others`}{/if}
			{DID[row.reason]}
			{#if many}{row.tracks.length} of your tracks{:else}<a class="title" href={trackHref(row.tracks[0].uri)}>{row.tracks[0].title}</a>{/if}
		</p>
			{#if row.text}<p class="said">{row.text}</p>{/if}
			<p class="when"><time datetime={row.at}>{shortAge(row.at) ?? shortDate(row.at)}</time>{#if row.moment !== undefined}{' · '}<a href={`${trackHref(row.tracks[0].uri)}?t=${row.moment}`}>at {clock(row.moment)}</a>{:else if row.href}{' · '}<a href={row.href} target="_blank" rel="noopener noreferrer">{row.app?.domain}</a>{:else if row.app}{' · '}{row.app.domain}{/if}</p>
		</div>
		<span class="covers">
			{#each row.tracks.slice(0, 3) as track (track.uri)}
				<a href={trackHref(track.uri)} aria-label={track.title}><Artwork src={covers[track.uri] && trackCover(covers[track.uri])} /></a>
			{/each}
		</span>
	</li>
{/snippet}

{#if items}
	{#each sections as section (section.name)}
		{#if sections.length > 1}<h2>{section.name}</h2>{/if}
		<ul>{#each section.rows as row (row.key)}{@render line(row)}{/each}</ul>
	{:else}
		{#if !cursor}<p class="state">nothing yet. likes, comments, shares and features show up here.</p>{/if}
	{/each}
	<LoadMore {cursor} {loading} error={failed ? 'could not load more notifications.' : ''} label="notifications" load={() => load(true)} retry={() => load(!!cursor)} />
{:else if failed}
	<LoadFailed what="your notifications" retry={() => load()} busy={loading} />
{:else}
	<Loading label="loading your notifications" inline />
{/if}

<style>
	h2 { margin: 1.5rem 0 0.35rem; color: var(--muted); font-size: var(--t-14); font-weight: 650; }
	ul { list-style: none; margin: 0 -0.75rem; padding: 0; }
	li { display: flex; align-items: center; gap: 0.85rem; min-height: 4rem; padding: 0.55rem 0.75rem; border-radius: 0.85rem; }
	li.new { background: color-mix(in srgb, var(--accent) 9%, transparent); }
	li + li.new { margin-top: 0.25rem; }
	.lead { position: relative; flex: none; width: 2.75rem; height: 2.75rem; }
	.face { display: block; width: 2.75rem; border-radius: 50%; overflow: hidden; }
	.pair .face { position: absolute; top: 0; left: 0; width: 1.95rem; }
	.pair .face + .face { inset: auto 0 0 auto; box-shadow: 0 0 0 2px var(--bg); }
	.why { position: absolute; right: -0.25rem; bottom: -0.2rem; display: grid; place-items: center; width: 1.25rem; height: 1.25rem; border-radius: 50%; background: var(--accent); color: var(--bg); box-shadow: 0 0 0 2px var(--bg); }
	.pair .why { right: auto; left: -0.2rem; }
	.words { flex: 1; min-width: 0; }
	p { color: var(--muted); font-size: var(--t-15-5); line-height: 1.35; overflow-wrap: anywhere; }
	p a { color: var(--text); font-weight: 650; }
	.said { display: -webkit-box; -webkit-box-orient: vertical; -webkit-line-clamp: 3; line-clamp: 3; overflow: hidden; margin: 0.15rem 0; color: var(--text); }
	.when { color: var(--faint); font-size: var(--t-13-6); font-variant-numeric: tabular-nums; }
	.when a { color: var(--muted); font-weight: 500; }
	.covers { display: flex; flex: none; }
	.covers a { display: block; width: 2.75rem; border-radius: 0.45rem; overflow: hidden; }
	.covers a + a { margin-inline-start: -1.6rem; box-shadow: 0 0 0 2px var(--bg); }
</style>
