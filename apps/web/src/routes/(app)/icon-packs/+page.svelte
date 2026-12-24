<script lang="ts">
	import { onMount } from 'svelte';
	import { resolve } from '$app/paths';
	import { accountIconPacks, browseIconPacks, ICON_SLOTS, packPictures, PLYR_DID, type IconPack } from '@plyr/next-core/icon-packs';
	import { auth } from '$lib/auth';
	import { faces, lookUp } from '$lib/account/faces.svelte';
	import PagedListing from '$lib/catalog/PagedListing.svelte';
	import IconColors from '$lib/icon-packs/IconColors.svelte';
	import PackCard from '$lib/icon-packs/PackCard.svelte';
	import { wearDraft, wearing, wearOurs, wearPack } from '$lib/icon-packs/wearing';
	import { localPacks, type LocalPack } from '$lib/storage/icon-pack-storage';

	let account = $state.raw(auth.getAuth());
	let drafts = $state.raw<LocalPack[]>([]);
	let firsts = $state.raw<IconPack[]>([]);
	onMount(() => {
		void localPacks().then(found => { drafts = found; }).catch(() => undefined);
		return auth.subscribe(() => { account = auth.getAuth(); });
	});
	// yours and plyr.fm's come straight from the accounts: everyone's list takes a moment to see a new one
	$effect(() => {
		const { did } = account;
		void Promise.all([did, PLYR_DID].map(maker => maker ? accountIconPacks(maker).catch(() => []) : [])).then(found => { if (account.did === did) firsts = found.flat(); });
	});
	const size = (count: number) => count === ICON_SLOTS.length ? 'every icon' : count === 1 ? '1 icon' : `${count} icons`;
	function by(did: string) {
		if (did === account.did) return 'you';
		if (did === PLYR_DID) return 'plyr.fm';
		lookUp(did);
		return faces[did]?.name ?? '';
	}
	const load = async (cursor?: string) => {
		const page = await browseIconPacks(cursor);
		return { object: 'list' as const, data: page.packs, has_more: !!page.cursor, next_cursor: page.cursor };
	};
</script>

<svelte:head><title>icon packs · plyr.fm</title></svelte:head>
{#snippet card(pack: IconPack)}
	<PackCard name={pack.name} note={[by(pack.did), size(pack.icons.length)].filter(Boolean).join(' · ')} icons={packPictures(pack)} on={wearing() === pack.uri}
		href={resolve('/(app)/icon-packs/[did]/[rkey]', { did: pack.did, rkey: pack.rkey })} onwear={() => wearPack(pack)} />
{/snippet}
{#snippet everyone(packs: IconPack[])}
	<ul>{#each packs.filter(pack => !firsts.some(first => first.uri === pack.uri)) as pack (pack.uri)}{@render card(pack)}{/each}</ul>
{/snippet}
<section class="page-content packs">
	<header>
		<div><h1>icon packs</h1><p class="lede">tap one to wear it. only you see it.</p></div>
		<IconColors />
	</header>
	<div class="grid">
		<ul>
			<PackCard name="plyr.fm's" note="the usual" icons={{}} on={!wearing()} onwear={wearOurs} />
			{#each drafts as draft (draft.id)}
				<PackCard name={draft.name || 'my icons'} note="only you can see it" icons={draft.icons} on={wearing() === draft.id} onwear={() => wearDraft(draft)} />
			{/each}
			{#each firsts as pack (pack.uri)}{@render card(pack)}{/each}
		</ul>
		<PagedListing {load} items={everyone} empty="" label="icon packs" key="icon-packs" />
	</div>
</section>

<style>
	.packs { max-width: 68rem; margin-inline: 0; }
	header { display: flex; flex-wrap: wrap; align-items: end; justify-content: space-between; gap: 0.9rem 1rem; margin-bottom: 1.3rem; }
	.lede { margin: 0.2rem 0 0; color: var(--faint); }
	.grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(min(22rem, 100%), 1fr)); gap: 1rem; }
	ul { display: contents; list-style: none; }
	.grid > :global(:not(ul)) { grid-column: 1 / -1; }
</style>
