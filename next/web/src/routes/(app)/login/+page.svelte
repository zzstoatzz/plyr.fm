<script lang="ts">
	import { goto } from '$app/navigation';
	import { resolve } from '$app/paths';
	import { onMount } from 'svelte';
	import { page } from '$app/state';
	import { auth, createAccount, login } from '$lib/auth';
	import { ACCOUNT_HOSTS, createAccountCopy } from '@plyr/next-core/account-hosts';
	import { returnPath } from '@plyr/next-core/return-path';
	import AccountInput from '$lib/AccountInput.svelte';
	import Artwork from '$lib/ui/Artwork.svelte';
	import { signInPreview, type SignInPreview } from '@plyr/next-core/sign-in-preview';

	let account = $state.raw(auth.getAuth());
	let handle = $state('');
	let busy = $state(false);
	let failure = $state('');
	const intent = $derived(returnPath(page.url.searchParams.get('return_to')));

	const adding = $derived(page.url.searchParams.has('addAccount'));
	let creating = $state(page.url.searchParams.has('create'));
	let host = $state<string>(ACCOUNT_HOSTS[0].url);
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

	// who the handle is and where the sign-in goes, shown before leaving plyr.fm
	let preview = $state.raw<SignInPreview>();
	const identifier = $derived(handle.trim().replace(/^at:\/\//, '').replace(/^@/, ''));
	$effect(() => {
		const query = identifier;
		preview = undefined;
		if (creating || !(query.includes('.') || query.startsWith('did:'))) return;
		const controller = new AbortController();
		const timer = setTimeout(() => {
			void signInPreview(query, controller.signal)
				.then(account => { if (account && !controller.signal.aborted) preview = account; })
				.catch(() => {});
		}, 300);
		return () => { clearTimeout(timer); controller.abort(); };
	});
	const signInHost = $derived(preview?.sign_in_host);

	async function create() {
		if (busy) return;
		failure = '';
		busy = true;
		try { await createAccount(host, intent); }
		catch {
			failure = 'could not reach that host. try again.';
			busy = false;
		}
	}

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
<svelte:head><title>{creating ? 'create account' : adding ? 'add an account' : again ? 'sign in again' : 'sign in'} · plyr.fm</title></svelte:head>

<section class="page-content login">
	<form onsubmit={event => { event.preventDefault(); if (creating) void create(); else void submit(handle); }}>
		<h1>{creating ? 'join plyr.fm' : adding ? 'add an account' : again ? 'sign in again' : 'sign in to plyr.fm'}</h1>
		{#if !again}
			<div class="mode" role="group" aria-label="sign in or create an account">
				<button type="button" aria-pressed={!creating} disabled={busy} onclick={() => { creating = false; failure = ''; }}>sign in</button>
				<button type="button" aria-pressed={creating} disabled={busy} onclick={() => { creating = true; failure = ''; }}>create account</button>
			</div>
		{/if}
		{#if creating}
			<fieldset class="hosts">
				<legend>{createAccountCopy.label}</legend>
				{#each ACCOUNT_HOSTS as item (item.url)}
					<label class="host"><input type="radio" name="host" value={item.url} bind:group={host} disabled={busy} /><span><strong>{item.name}</strong><small><a href={item.info_url} target="_blank" rel="noopener">{item.description}</a></small></span></label>
				{/each}
			</fieldset>
			<p class="subtle hint">{createAccountCopy.hint}</p>
			{#if failure}<p class="failure" role="alert">{failure}</p>{/if}
			<button class="submit" type="submit" disabled={busy}>{busy ? 'redirecting…' : 'create account'}</button>
			<p class="subtle hint">you’ll come straight back here after. plyr.fm never sees your password.</p>
		{:else}
		{#if again}<p class="subtle hint">you're signed in{account.handle ? ` as @${account.handle}` : ''}. signing in again updates what plyr.fm is allowed to do for you. <a href={intent ?? '/'}>go back</a></p>{/if}
		<label for="account-handle">atmosphere account</label>
		<AccountInput bind:value={handle} disabled={busy} />
		{#if preview}
			<div class="preview" aria-live="polite">
				<span class="avatar"><Artwork src={preview.avatar_url} fallbackIcon="user" eager /></span>
				<span class="who">
					<strong class="truncate">{preview.display_name || '@' + preview.handle}</strong>
					{#if preview.display_name}<small class="truncate">@{preview.handle}</small>{/if}
				</span>
			</div>
		{:else}
			<p class="subtle hint">your handle from Bluesky, Blacksky, or another atmosphere app</p>
		{/if}
		{#if failure || account.error}<p class="failure" role="alert">{failure || account.error}</p>{/if}
		<button class="submit" type="submit" disabled={busy || !handle.trim()}>{busy ? (signInHost ? `taking you to ${signInHost}…` : 'redirecting…') : signInHost ? `continue at ${signInHost}` : 'sign in'}</button>
		{#if account.scopeRejected}
			<button type="button" class="text-button" disabled={busy || !handle.trim()} onclick={() => submit(handle, true)}>sign in on this device</button>
		{/if}
		{/if}
		<p class="subtle hint">by continuing you agree to the <a href={resolve('/(app)/terms')}>terms</a> and <a href={resolve('/(app)/privacy')}>privacy policy</a></p>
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
	.mode { display: grid; grid-template-columns: 1fr 1fr; border: 1px solid var(--line); border-radius: 0.65rem; overflow: hidden; margin-bottom: 0.35rem; }
	.mode button { min-height: 2.75rem; border: 0; border-radius: 0; background: none; color: var(--muted); font-weight: 650; }
	.mode button[aria-pressed='true'] { background: var(--accent); color: var(--on-accent); }
	.hosts { border: 0; margin: 0; padding: 0; display: grid; gap: 0.45rem; min-inline-size: 0; }
	.hosts legend { font-weight: 600; margin-bottom: 0.4rem; padding: 0; }
	.host { display: flex; align-items: center; gap: 0.7rem; min-height: 3.25rem; padding: 0.55rem 0.8rem; border: 1px solid var(--line); border-radius: 0.65rem; cursor: pointer; }
	.host:has(input:checked) { border-color: var(--accent); }
	.host input { accent-color: var(--accent); width: 1.1rem; height: 1.1rem; margin: 0; }
	.host span { display: grid; }
	.host small { color: var(--muted); font-size: var(--t-14-4); }
	.host small a { color: inherit; }
	.preview { display: flex; align-items: center; gap: 0.65rem; min-width: 0; }
	.preview .avatar { display: block; width: 2.25rem; height: 2.25rem; flex: none; border-radius: 50%; overflow: hidden; }
	.who { display: grid; min-width: 0; }
	.who strong { font-size: var(--t-14); font-weight: 650; }
	.who small { color: var(--muted); font-size: var(--t-12-8); }
	.submit { width: 100%; background: var(--accent); color: var(--on-accent); padding: 0.6rem; min-height: 2.75rem; border-radius: 0.55rem; border: 0; font-weight: 650; }
</style>
