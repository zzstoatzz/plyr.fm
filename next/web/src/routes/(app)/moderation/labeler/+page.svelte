<script lang="ts">
	import { onMount } from 'svelte';
	import { applyLabelerChange, currentIdentity, LABELER, pointsAtNext, requestCode } from '@plyr/next-core/labeler-identity';
	import { auth, canChangeIdentity, finishIdentityChange, grantFailure, signInForIdentity } from '$lib/auth';
	import Loading from '$lib/ui/Loading.svelte';

	let account = $state.raw(auth.getAuth());
	let done = $state<boolean | null>(null);
	let readError = $state('');
	let step = $state<'start' | 'code'>('start');
	let code = $state('');
	let busy = $state(false);
	let error = $state('');

	const ready = $derived(account.did === LABELER.did && !!account.agent && canChangeIdentity());

	// the change is made: the sign-in that made it has nothing left to do, so back to the account that started it
	$effect(() => { if (done && account.did === LABELER.did) void finishIdentityChange(LABELER.did); });

	onMount(() => {
		const stop = auth.subscribe(() => { account = auth.getAuth(); });
		void check();
		return stop;
	});

	async function check() {
		readError = '';
		try {
			const changed = pointsAtNext(await currentIdentity());
			if (!done) done = changed;
		}
		catch (failure) { readError = failure instanceof Error ? failure.message : "couldn't read the account's identity."; }
	}

	async function signIn() {
		busy = true;
		error = '';
		try { await signInForIdentity(LABELER.handle, '/moderation/labeler'); }
		catch (failure) { error = grantFailure(failure) ?? ''; busy = false; }
	}

	async function sendCode() {
		if (!account.agent) return;
		busy = true;
		error = '';
		try { await requestCode(account.agent); step = 'code'; }
		catch (failure) { error = failure instanceof Error ? failure.message : "couldn't send the code. try again."; }
		finally { busy = false; }
	}

	async function apply(event: SubmitEvent) {
		event.preventDefault();
		if (!account.agent || !code.trim()) return;
		busy = true;
		error = '';
		// the directory accepted the change; reading it straight back can still show the old identity
		try { await applyLabelerChange(account.agent, code); done = true; }
		// the code stays in the field, so trying again keeps it
		catch (failure) { error = failure instanceof Error ? failure.message : "that didn't go through. try again."; }
		finally { busy = false; }
	}
</script>

<svelte:head><title>moderation labels · plyr.fm</title></svelte:head>

<div class="page-content">
	<h1>moderation labels</h1>
	<p class="subtle">points {LABELER.handle} at next.plyr.fm, so Bluesky and other apps read its labels from here.</p>

	{#if readError}
		<p class="error" role="alert">{readError} <button class="text-button" type="button" onclick={check}>try again</button></p>
	{:else if done === null || !account.ready}
		<Loading label="loading" />
	{:else if done}
		<p class="state">done. {LABELER.handle}'s labels come from next.plyr.fm now.</p>
		{#if account.did === LABELER.did}<p class="subtle">you're still signed in as {LABELER.handle} on this tab. switch back from the account menu.</p>{/if}
	{:else if !ready}
		<div class="step">
			<p>sign in as {LABELER.handle}. it asks for one permission: changing the account's identity.</p>
			<p class="subtle">have its password ready before you tap this: Bluesky's sign-in page gives up after five minutes without a step. if it says the session expired, come back here and tap it again.</p>
			<button class="hero-pill primary" type="button" disabled={busy} onclick={signIn}>{busy ? 'opening…' : `sign in as ${LABELER.handle}`}</button>
		</div>
	{:else if step === 'start'}
		<div class="step">
			<p>Bluesky emails a code to {LABELER.handle}'s address to confirm the change.</p>
			<button class="hero-pill primary" type="button" disabled={busy} onclick={sendCode}>{busy ? 'sending…' : 'email me the code'}</button>
		</div>
	{:else}
		<form class="step" onsubmit={apply}>
			<label><span>code from the email</span>
				<input bind:value={code} autocomplete="one-time-code" autocapitalize="characters" spellcheck="false" disabled={busy} /></label>
			<div class="row">
				<button class="hero-pill primary" type="submit" disabled={busy || !code.trim()}>{busy ? 'updating…' : 'update the account'}</button>
				<button class="text-button" type="button" disabled={busy} onclick={sendCode}>send a new code</button>
			</div>
		</form>
	{/if}
	{#if error}<p class="error" role="alert">{error}</p>{/if}
</div>

<style>
	h1 { font-size: 1.6rem; margin-bottom: 0.4rem; }
	.subtle { margin-bottom: 1.25rem; }
	.step { display: flex; flex-direction: column; align-items: start; gap: 0.75rem; max-width: 32rem; }
	label { display: flex; flex-direction: column; gap: 0.3rem; width: 100%; color: var(--muted); font-size: var(--t-13-6); }
	input { width: 100%; font: inherit; font-size: 16px; padding: 0.55rem 0.7rem; border: 1px solid var(--line); border-radius: 0.65rem; background: var(--bg); color: var(--text); letter-spacing: 0.05em; }
	.row { display: flex; align-items: center; gap: 1rem; flex-wrap: wrap; }
	.error { color: light-dark(#b42318, #ff8a80); font-size: var(--t-13-6); margin-top: 0.75rem; }
</style>
