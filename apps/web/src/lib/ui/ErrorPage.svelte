<script lang="ts">
	import { resolve } from '$app/paths';
	import { goto } from '$app/navigation';
	import { page } from '$app/state';
	import { resolveHandle } from '@plyr/next-core/auth-state';
	import { profileApp, profileLink } from '$lib/profile-link';
	import PageTitle from '$lib/ui/PageTitle.svelte';

	const missing = $derived(page.status === 404);
	const actor = $derived(missing ? page.params.actor : undefined);
	const offline = $derived(!!page.error?.offline);
	let elsewhere = $state<string>();
	let trying = $state(false);

	/** Asks for this page again without leaving the app, so what's playing keeps playing. */
	async function retry() {
		if (trying) return;
		trying = true;
		await goto(page.url, { replaceState: true, invalidateAll: true, keepFocus: true });
		trying = false;
	}

	// someone not on plyr.fm can still have a profile in the atmosphere: link to it when the handle resolves
	$effect(() => {
		elsewhere = undefined;
		const name = actor;
		if (!name || name.startsWith('did:')) return;
		let live = true;
		resolveHandle(name).then(did => { if (live && typeof did === 'string') elsewhere = name; }, () => undefined);
		return () => { live = false; };
	});
</script>

<svelte:window ononline={() => { if (offline) void retry(); }} />
<PageTitle name={missing ? 'not found' : offline ? 'no connection' : 'something went wrong'} />

<div class="page-content error">
	{#if missing}<img src="https://all-the.bufo.zone/bufo-shrug.png" alt="" width="180" height="180" />{/if}
	<h1>{missing ? '404' : offline ? 'no connection' : 'hmm'}</h1>
	<p class="subtle">{missing ? (page.error?.message ?? "we couldn't find what you're looking for") : (page.error?.message ?? "plyr.fm couldn't load this page.")}</p>
	<div class="links">
		{#if elsewhere}
			<a class="text-button" href={profileLink(elsewhere)} target="_blank" rel="noopener noreferrer">see @{elsewhere} on {profileApp()}</a>
		{/if}
		{#if missing}
			<a class="text-button" href={resolve('/search')}>search plyr.fm</a>
		{:else}
			<button class="text-button" type="button" disabled={trying} onclick={retry}>{trying ? 'trying…' : 'try again'}</button>
		{/if}
		<a class="text-button" href={resolve('/')}>go home</a>
	</div>
</div>

<style>
	.error { display: grid; align-content: center; justify-items: center; text-align: center; gap: 0.65rem; min-height: 70dvh; }
	img { object-fit: contain; }
	h1 { font-size: clamp(2.7rem, 8vw, 4rem); }
	.links { display: flex; flex-wrap: wrap; justify-content: center; gap: 0.25rem; }
	.links :is(a, button) { color: var(--accent); }
</style>
