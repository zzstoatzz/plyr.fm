<script lang="ts">
	import { goto } from '$app/navigation';
	import { resolve } from '$app/paths';
	import { onMount } from 'svelte';
	import { page } from '$app/state';
	import { auth, login } from '$lib/auth';
	import { returnPath } from '@plyr/next-core/return-path';
	import AccountInput from '$lib/AccountInput.svelte';

	let account = $state.raw(auth.getAuth());
	let handle = $state('');
	let busy = $state(false);
	let failure = $state('');
	const intent = $derived(returnPath(page.url.searchParams.get('return_to')));

	const adding = $derived(page.url.searchParams.has('addAccount'));
	// signed in already, this page is for signing in again (a permission this session doesn't have)
	const again = $derived(!!account.did && !adding);

	// who was signed in when the page settled; a different account after that (a switch, a restore
	// that finished late, another tab) means there is nothing left to sign in for here
	let arrivedAs: string | null | undefined;
	function follow() {
		if (!account.ready || busy) return;
		if (arrivedAs === undefined) { arrivedAs = account.did; return; }
		if (account.did && account.did !== arrivedAs) void goto(intent ?? '/', { replaceState: true });
	}
	onMount(() => {
		follow();
		return auth.subscribe(() => { account = auth.getAuth(); follow(); });
	});

	// signing in again is for the account already in use: start from its handle
	let prefilled = false;
	$effect(() => {
		if (!again || prefilled || !account.handle) return;
		prefilled = true;
		if (!handle) handle = account.handle;
	});

	async function submit(value: string, deviceOnly = page.url.searchParams.get('deviceOnly') === 'true') {
		const identifier = value.trim().replace(/^at:\/\//, '').replace(/^@/, '');
		if (!identifier || busy) return;
		handle = identifier;
		failure = '';
		busy = true;
		try { await login(identifier, deviceOnly, intent, page.url.searchParams.has('addAccount')); }
		catch {
			failure = 'could not sign in. check your handle and try again.';
			busy = false;
		}
	}
</script>

<svelte:window onpageshow={event => { if (event.persisted) busy = false; }} />
<svelte:head><title>{adding ? 'add an account' : again ? 'sign in again' : 'sign in'} · plyr.fm</title></svelte:head>

<section class="page-content login">
	<form onsubmit={event => { event.preventDefault(); void submit(handle); }}>
		<h1>{adding ? 'add an account' : again ? 'sign in again' : 'sign in to plyr.fm'}</h1>
		{#if again}<p class="subtle hint">you're signed in{account.handle ? ` as @${account.handle}` : ''}. signing in again updates what plyr.fm is allowed to do for you. <a href={intent ?? '/'}>go back</a></p>{/if}
		<label for="account-handle">atmosphere account</label>
		<AccountInput bind:value={handle} disabled={busy} select={value => { void submit(value); }} />
		<p class="subtle hint">your handle from Bluesky, Blacksky, or another atmosphere app</p>
		{#if failure || account.error}<p class="failure" role="alert">{failure || account.error}</p>{/if}
		<button class="submit" type="submit" disabled={busy || !handle.trim()}>{busy ? 'redirecting…' : 'sign in'}</button>
		{#if account.scopeRejected}
			<button type="button" class="text-button" disabled={busy || !handle.trim()} onclick={() => submit(handle, true)}>sign in on this device</button>
		{/if}
		<p class="subtle hint">by signing in you agree to the <a href={resolve('/(app)/terms')}>terms</a> and <a href={resolve('/(app)/privacy')}>privacy policy</a></p>
	</form>
</section>

<style>
	.login { min-height: min(42rem, 85dvh); display: grid; align-items: center; }
	form { width: min(100%, 27rem); margin-inline: auto; display: grid; gap: 0.65rem; padding: clamp(1rem, 4vw, 1.65rem); background: var(--surface); border: 1px solid var(--line); border-radius: 0.9rem; }
	h1 { font-size: 1.55rem; margin-bottom: 0.5rem; }
	label { font-weight: 600; }
	.hint, .failure { font-size: var(--t-14-4); }
	.failure { color: var(--danger, #bd2727); }
	.hint a { color: var(--accent); }
	.submit { width: 100%; background: var(--accent); color: var(--on-accent); padding: 0.6rem; min-height: 2.75rem; border-radius: 0.55rem; border: 0; font-weight: 650; }
</style>
