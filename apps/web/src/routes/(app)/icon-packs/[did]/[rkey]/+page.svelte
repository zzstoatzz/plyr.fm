<script lang="ts">
	import { onMount } from 'svelte';
	import { goto } from '$app/navigation';
	import { resolve } from '$app/paths';
	import { page } from '$app/state';
	import { deleteIconPack, iconLabel, missingPair, PLYR_DID } from '@plyr/next-core/icon-packs';
	import { ICON_GROUPS, type SwappableIcon } from '@plyr/next-core/icons';
	import { sayFailure } from '@plyr/next-core/plain-error';
	import { auth } from '$lib/auth';
	import { faces, lookUp } from '$lib/account/faces.svelte';
	import { shareLink } from '$lib/share';
	import Drawing from '$lib/icon-packs/Drawing.svelte';
	import IconColors from '$lib/icon-packs/IconColors.svelte';
	import { wearing, wearOurs, wearPack } from '$lib/icon-packs/wearing';
	import ReportSheet from '$lib/moderation/ReportSheet.svelte';
	import { toast } from '$lib/toast.svelte';
	import Icon from '$lib/ui/Icon.svelte';
	import Sheet from '$lib/ui/Sheet.svelte';

	let { data } = $props();
	const pack = $derived(data.pack);
	const icons = $derived(new Map(pack.icons.map(icon => [icon.slot, icon])));
	const artistOf = (uri: string) => uri.split('/')[2];
	const makers = $derived([...new Set([pack.did, ...pack.icons.map(icon => artistOf(icon.drawing.uri))])]);
	$effect(() => makers.filter(did => did !== PLYR_DID).forEach(lookUp));
	const nameOf = (did: string) => did === PLYR_DID ? 'plyr.fm' : faces[did]?.name ?? '';
	const by = $derived(nameOf(pack.did));
	const others = $derived(makers.slice(1).map(nameOf).filter(Boolean));
	const on = $derived(wearing() === pack.uri);
	let account = $state.raw(auth.getAuth());
	onMount(() => auth.subscribe(() => { account = auth.getAuth(); }));
	const mine = $derived(account.did === pack.did);
	let report = $state<ReportSheet>();
	let confirm = $state<Sheet>();
	let deleting = $state(false);
	let failed = $state('');

	async function share() {
		const done = await shareLink(pack.name, page.url);
		if (done === 'copied') toast.success('link copied');
		else if (done === 'failed') toast.error("couldn't share that. copy the address instead.");
	}

	async function change() {
		if (!on) await wearPack(pack);
		await goto(resolve('/(app)/icon-packs/edit'));
	}

	async function remove() {
		if (!account.rpc || deleting) return;
		deleting = true;
		failed = '';
		try {
			await deleteIconPack(account.rpc, pack);
			if (on) wearOurs();
			confirm?.close();
			toast.success(`deleted ${pack.name}`);
			await goto(resolve('/(app)/icon-packs'));
		} catch (error) { failed = sayFailure(error, "couldn't delete that. try again."); }
		finally { deleting = false; }
	}
	const lonely = (slot: SwappableIcon) => missingPair(slot, item => icons.has(item));
</script>

<svelte:head><title>{pack.name} · icon packs · plyr.fm</title></svelte:head>
<section class="page-content pack">
	<a class="up" href={resolve('/(app)/icon-packs')}><Icon name="back" size={16} />icon packs</a>
	<h1>{pack.name}</h1>
	<p class="lede">{by ? `by ${by}` : ''}{others.length ? `${by ? ', ' : ''}with drawings by ${others.join(', ')}` : ''}</p>
	<div class="actions">
		<button type="button" class="hero-pill" class:primary={!on} aria-pressed={on} onclick={() => on ? wearOurs() : wearPack(pack)}>{on ? 'wearing' : 'wear it'}</button>
		<button type="button" class="hero-pill" onclick={change}>change icons</button>
		<button type="button" class="hero-round" aria-label={`share ${pack.name}`} onclick={share}><Icon name="share" size={20} /></button>
		{#if mine}<button type="button" class="hero-round" aria-label={`delete ${pack.name}`} onclick={() => { failed = ''; confirm?.show(); }}><Icon name="trash" size={20} /></button>
		{:else if account.did}<button type="button" class="hero-round" aria-label={`report ${pack.name}`} onclick={() => report?.show()}><Icon name="report" size={20} /></button>{/if}
	</div>
	<IconColors />
	{#each ICON_GROUPS as group (group.name)}
		{@const drawn = group.icons.filter(slot => icons.has(slot))}
		{#if drawn.length}
			<h2>{group.name}</h2>
			<ul>
				{#each drawn as slot (slot)}
					{@const icon = icons.get(slot)!}
					<li>
						<Drawing picture={{ did: artistOf(icon.drawing.uri), image: icon.image }} {slot} size={50} />
						<span class="truncate">{iconLabel(slot)}</span>
						{#if lonely(slot)}<small>needs {iconLabel(lonely(slot)!)} too</small>{/if}
					</li>
				{/each}
			</ul>
		{/if}
	{/each}
</section>
<ReportSheet bind:this={report} kind="pack" subject={pack.uri} name={pack.name} owner={by} returnTo={page.url.pathname} />
<Sheet bind:this={confirm} title={`delete ${pack.name}?`} busy={deleting}>
	<div class="confirm">
		<p>anyone using it goes back to plyr.fm's icons. the drawings stay in doodl.</p>
		{#if failed}<p role="alert">{failed}</p>{/if}
		<button type="button" class="hero-pill primary" disabled={deleting} onclick={remove}>{deleting ? 'deleting…' : 'delete'}</button>
	</div>
</Sheet>

<style>
	.pack { max-width: 52rem; margin-inline: 0; }
	.up { display: inline-flex; align-items: center; gap: 0.35rem; min-height: 2.75rem; color: var(--faint); font-size: var(--t-14-4); }
	h1 { overflow-wrap: anywhere; }
	.lede { min-height: 1.5em; margin: 0.2rem 0 1rem; color: var(--faint); }
	.actions { display: flex; flex-wrap: wrap; gap: 0.6rem; margin-bottom: 1rem; }
	h2 { margin: 1.6rem 0 0.6rem; font-size: var(--t-16); }
	ul { display: grid; grid-template-columns: repeat(auto-fill, minmax(5.4rem, 1fr)); gap: 0.6rem; margin: 0; padding: 0; list-style: none; }
	li { display: grid; justify-items: center; align-content: start; gap: 0.35rem; min-width: 0; padding: 0.8rem 0.3rem 0.6rem; border-radius: 0.85rem; background: var(--surface); font-size: var(--t-12-8); }
	li .truncate { max-width: 100%; }
	li small { color: var(--faint); text-align: center; }
	.confirm { display: grid; gap: 1rem; justify-items: start; padding: 0.2rem 1.25rem 0.75rem; }
	.confirm p { color: var(--muted); }
	@media (max-width: 720px) { ul { grid-template-columns: repeat(4, minmax(0, 1fr)); } }
</style>
