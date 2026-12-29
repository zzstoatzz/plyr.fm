<script lang="ts">
	import { goto } from '$app/navigation';
	import { resolve } from '$app/paths';
	import { onMount } from 'svelte';
	import { page } from '$app/state';
	import { auth, createAccount, login } from '$lib/auth';
	import { ACCOUNT_HOSTS, createAccountCopy, signInCopy } from '@plyr/next-core/account-hosts';
	import { sayFailure } from '@plyr/next-core/plain-error';
	import { returnPath } from '@plyr/next-core/return-path';
	import AccountInput from '$lib/AccountInput.svelte';
	import Artwork from '$lib/ui/Artwork.svelte';
	import Icon from '$lib/ui/Icon.svelte';
	import { previewSignIn, typedAccount } from '$lib/account/sign-in-preview.svelte';
	import PageTitle from '$lib/ui/PageTitle.svelte';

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
	const lookup = previewSignIn(() => typedAccount(handle), () => !creating);
	const preview = $derived(lookup.current);
	const signInHost = $derived(preview?.sign_in_host);
	const hostName = $derived(ACCOUNT_HOSTS.find(item => item.url === host)?.name ?? 'your new host');
	// the found account stands in for the field once it loses focus; the hint stays so nothing below moves
	let typing = $state(false);
	function notYou() {
		handle = '';
		requestAnimationFrame(() => document.getElementById('account-handle')?.focus());
	}

	async function create() {
		if (busy) return;
		failure = '';
		busy = true;
		try { await createAccount(host, intent); }
		catch (error) {
			failure = sayFailure(error, 'could not reach that host. try again.');
			busy = false;
		}
	}

	async function submit(value: string, deviceOnly = page.url.searchParams.get('deviceOnly') === 'true') {
		const identifier = typedAccount(value);
		if (!identifier || busy) return;
		handle = identifier;
		failure = '';
		busy = true;
		try { await login(identifier, deviceOnly, intent, page.url.searchParams.has('addAccount')); }
		catch (error) {
			failure = sayFailure(error, 'could not sign in. check your handle and try again.');
			busy = false;
		}
	}
</script>

<svelte:window onpageshow={event => { if (event.persisted) busy = false; }} />
<PageTitle name={creating ? 'create account' : adding ? 'add an account' : again ? 'sign in again' : 'sign in'} />

{#snippet bluesky()}<svg aria-hidden="true" viewBox="0 0 600 530" width="13" height="12"><path fill="currentColor" d="m135.72 44.03c66.496 49.921 138.02 151.14 164.28 205.46 26.262-54.316 97.782-155.54 164.28-205.46 47.98-36.021 125.72-63.892 125.72 24.795 0 17.712-10.155 148.79-16.111 170.07-20.703 73.984-96.144 92.854-163.25 81.433 117.3 19.964 147.14 86.092 82.697 152.22-122.39 125.59-175.91-31.511-189.63-71.766-2.514-7.3797-3.6904-10.832-3.7077-7.8964-0.0174-2.9357-1.1937 0.51669-3.7077 7.8964-13.714 40.255-67.233 197.36-189.63 71.766-64.444-66.128-34.605-132.26 82.697-152.22-67.108 11.421-142.55-7.4491-163.25-81.433-5.9562-21.282-16.111-152.36-16.111-170.07 0-88.687 77.742-60.816 125.72-24.795z"/></svg>{/snippet}
{#snippet blacksky()}<svg aria-hidden="true" viewBox="0 0 88 75" width="12" height="11"><path fill="currentColor" d="M52.7 9.8c-3.3 3.3-3.3 8.7 0 12l6.7 6.7-3 3-6.7-6.7c-3.3-3.3-8.7-3.3-12 0l-6.5 6.5-2.8-2.8 6.5-6.5c3.3-3.3 3.3-8.7 0-12l-6.7-6.7 3-3 6.7 6.7c3.3 3.3 8.7 3.3 12 0l6.7-6.7 2.8 2.8zM24.4 23.2c-1.2 4.5 1.5 9.2 6 10.4l9.1 2.4-1.1 4.1-9.1-2.4c-4.5-1.2-9.2 1.5-10.4 6l-2.4 8.8-3.8-1 2.4-8.8c1.2-4.5-1.5-9.2-6-10.4L0 29.9l1.1-4.1 9.1 2.4c4.5 1.2 9.2-1.5 10.4-6l2.4-9.1 3.8 1zM67.4 22c1.2 4.5 5.8 7.2 10.4 6l9.1-2.4 1.1 4.1-9.1 2.4c-4.5 1.2-7.2 5.9-6 10.4l2.4 8.8-3.8 1-2.4-8.8c-1.2-4.5-5.9-7.2-10.4-6l-9.1 2.4-1.1-4.1 9.1-2.4c4.5-1.2 7.2-5.9 6-10.4l-2.4-9.1 3.8-1zM45.9 44.6c0 4.7 3.8 8.5 8.5 8.5h9.5v4.3h-9.5c-4.7 0-8.5 3.8-8.5 8.5V75H42v-9.2c0-4.7-3.8-8.5-8.5-8.5H24v-4.3h9.5c4.7 0 8.5-3.8 8.5-8.5v-9.5h3.9z"/></svg>{/snippet}

<section class="page-content login">
	<div class="stack">
		<form onsubmit={event => { event.preventDefault(); if (creating) void create(); else void submit(handle); }}>
			<header>
				<span class="mark" aria-hidden="true">✻</span>
				<h1>{creating ? 'join plyr.fm' : adding ? 'add an account' : again ? 'sign in again' : 'sign in to plyr.fm'}</h1>
			</header>
			{#if creating}
				<fieldset class="hosts">
					<legend>{createAccountCopy.label}</legend>
					{#each ACCOUNT_HOSTS as item (item.url)}
						<label class="host"><input type="radio" name="host" value={item.url} bind:group={host} disabled={busy} /><span><strong>{item.name}</strong><small><a href={item.info_url} target="_blank" rel="noopener">{item.description}</a></small></span></label>
					{/each}
					<p class="hint">{createAccountCopy.hint}</p>
				</fieldset>
				{#if failure}<p class="failure" role="alert">{failure}</p>{/if}
				<div class="go">
					<button class="submit" type="submit" disabled={busy}>{busy ? `taking you to ${hostName}…` : `continue at ${hostName}`}<Icon name="external" size={15} /></button>
					<p class="hint">{signInCopy.comeBack}</p>
				</div>
				<p class="switch">{signInCopy.haveOne[0]} <button type="button" class="link" disabled={busy} onclick={() => { creating = false; typing = false; failure = ''; }}>{signInCopy.haveOne[1]}</button></p>
			{:else}
				{#if again}<p class="hint">you're signed in{account.handle ? ` as @${account.handle}` : ''}. signing in again updates what plyr.fm is allowed to do for you. <a href={intent ?? '/'}>go back</a></p>{/if}
				<div class="field" onfocusin={event => { if (event.target instanceof HTMLInputElement) typing = true; }} onfocusout={event => { if (!event.currentTarget.contains(event.relatedTarget as Node | null)) typing = false; }}>
					<label id="account-handle-label" for="account-handle">{signInCopy.field}</label>
					{#if preview && !typing}
						<div class="preview" role="group" aria-labelledby="account-handle-label" aria-live="polite">
							<span class="avatar"><Artwork src={preview.avatar_url} fallbackIcon="user" eager /></span>
							<span class="who">
								<strong class="truncate">{preview.display_name || '@' + preview.handle}</strong>
								{#if preview.display_name}<small class="truncate">@{preview.handle}</small>{/if}
							</span>
							{#if !busy}<button type="button" class="link" onclick={notYou}>not you?</button>{/if}
						</div>
					{:else}
						<AccountInput bind:value={handle} disabled={busy} />
					{/if}
					{#if !again}<p class="hint works">works with <span>{@render bluesky()} Bluesky</span>, <span>{@render blacksky()} Blacksky</span>, and more</p>{/if}
				</div>
				{#if failure || account.error}<p class="failure" role="alert">{failure || account.error}</p>{/if}
				<div class="go">
					<button class="submit" type="submit" disabled={busy || !handle.trim()}>{busy ? (signInHost ? `taking you to ${signInHost}…` : 'redirecting…') : signInHost ? `continue at ${signInHost}` : 'sign in'}{#if signInHost && !busy}<Icon name="external" size={15} />{/if}</button>
					<!-- held open before there's a host, so nothing below shifts when it appears -->
					<p class="hint" class:unset={!signInHost} aria-hidden={!signInHost}>{signInCopy.password}</p>
					{#if account.scopeRejected}
						<button type="button" class="link" disabled={busy || !handle.trim()} onclick={() => submit(handle, true)}>sign in on this device</button>
					{/if}
				</div>
				{#if !again}
					<p class="switch">{signInCopy.newHere[0]} <button type="button" class="link" disabled={busy} onclick={() => { creating = true; typing = false; failure = ''; }}>{signInCopy.newHere[1]}</button></p>
				{/if}
			{/if}
		</form>
		<p class="terms">by {creating ? 'joining' : 'signing in'} you agree to the <a href={resolve('/(app)/terms')}>terms</a> and <a class="keep" href={resolve('/(app)/privacy')}>privacy policy</a></p>
	</div>
</section>

<style>
	/* held from the top, so suggestions and errors push down and never move the field under a thumb */
	.login { padding-top: clamp(1rem, 12dvh, 7rem); }
	.stack { width: min(100%, 25rem); margin-inline: auto; display: grid; gap: 0.85rem; }
	form { display: grid; gap: 1.25rem; padding: clamp(1.25rem, 5vw, 1.75rem); background: var(--surface); border: 1px solid var(--line); border-radius: 1rem; }
	header { display: grid; justify-items: center; gap: 0.35rem; text-align: center; }
	.mark { color: var(--accent); font-size: 2rem; line-height: 1; }
	h1 { font-size: 1.6rem; margin: 0; }
	.field, .go { display: grid; gap: 0.5rem; }
	label { font-weight: 650; font-size: var(--t-14); color: var(--muted); }
	.hint, .failure { margin: 0; font-size: var(--t-13-6); color: var(--faint); }
	.go .hint { text-align: center; }
	.go .unset { visibility: hidden; }
	.hint a { color: var(--accent); }
	.works { white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
	.works span { color: var(--muted); white-space: nowrap; }
	.works svg { vertical-align: -1px; }
	.failure { color: var(--danger); }
	.hosts { border: 0; margin: 0; padding: 0; display: grid; gap: 0.5rem; min-inline-size: 0; }
	.hosts legend { font-weight: 650; font-size: var(--t-14); color: var(--muted); margin-bottom: 0.5rem; padding: 0; }
	.host { display: flex; align-items: center; gap: 0.75rem; min-height: 3.25rem; padding: 0.6rem 0.85rem; border: 1px solid var(--line); border-radius: 0.65rem; cursor: pointer; color: var(--text); font-size: var(--t-16); }
	.host:has(input:checked) { border-color: var(--accent); }
	.host input { accent-color: var(--accent); width: 1.1rem; height: 1.1rem; margin: 0; }
	.host span { display: grid; }
	.host small { color: var(--faint); font-size: var(--t-13-6); font-weight: 400; }
	.host small a { color: inherit; }
	/* as tall as the field it stands in for, so the button under it never moves */
	.preview { display: flex; align-items: center; gap: 0.7rem; min-width: 0; height: 3.015rem; box-sizing: border-box; padding: 0.4rem 0.3rem 0.4rem 0.5rem; border: 1px solid var(--line); border-radius: 0.55rem; background: var(--bg); }
	.preview .avatar { display: block; width: 2.1rem; height: 2.1rem; flex: none; border-radius: 50%; overflow: hidden; }
	.who { display: grid; flex: 1; min-width: 0; }
	.who strong { font-size: var(--t-15); font-weight: 650; }
	.who small { color: var(--faint); font-size: var(--t-12-8); }
	.submit { display: flex; align-items: center; justify-content: center; gap: 0.45rem; width: 100%; background: var(--accent); color: var(--on-accent); padding: 0.6rem; min-height: 2.9rem; border-radius: 0.65rem; border: 0; font-weight: 700; font-size: var(--t-16); }
	.submit:disabled { background: var(--hover); color: var(--faint); opacity: 1; }
	.link { border: 0; background: none; padding: 0.5rem 0.4rem; min-height: 2.75rem; color: var(--accent); font: inherit; font-weight: 700; }
	.switch { margin: 0 calc(-1 * clamp(1.25rem, 5vw, 1.75rem)) calc(-1 * clamp(1.25rem, 5vw, 1.75rem)); padding: 0.35rem 1rem; border-top: 1px solid var(--line); text-align: center; font-size: var(--t-14); color: var(--faint); }
	.terms { margin: 0; text-align: center; font-size: var(--t-12-8); color: var(--faint); text-wrap: balance; }
	.terms .keep { white-space: nowrap; }
	.terms a { color: var(--muted); text-decoration: underline; text-underline-offset: 2px; }
	.preview .link { font-size: var(--t-14); }
	@media (max-width: 22rem) { .works { white-space: normal; text-wrap: balance; } }
</style>
