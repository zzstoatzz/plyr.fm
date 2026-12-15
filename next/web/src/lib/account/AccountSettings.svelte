<script lang="ts">
	import { onMount } from 'svelte';
	import { goto } from '$app/navigation';
	import { page } from '$app/state';
	import { resolve } from '$app/paths';
	import { auth, forgetAccount, otherAccounts, signOutHere, signBackIn, switchAccount, SwitchError, type OtherAccount } from '$lib/auth';
	import { isModerator } from '$lib/moderation/client';
	import { accountIdentity } from '$lib/api';
	import Artwork from '$lib/ui/Artwork.svelte';
	import Icon from '$lib/ui/Icon.svelte';
	import { toast } from '$lib/toast.svelte';
	import { forgetFace } from './faces.svelte';

	// settings › account: who you're signed in as, the other accounts this browser knows, and signing out
	let { did, handle }: { did: string; handle: string | null } = $props();
	let others = $state.raw<OtherAccount[]>([]);
	let switching = $state(false);
	let failure = $state.raw<{ did: string; message: string }>();
	let faces = $state.raw<Record<string, { avatar?: string; name?: string }>>({});
	const moderator = $derived(isModerator(did));
	const me = $derived(faces[did]);

	/** an account's name and picture, fetched once per page load */
	async function face(target: string) {
		if (target in faces) return;
		faces = { ...faces, [target]: {} };
		const found = await accountIdentity(target, new AbortController().signal).catch(() => ({}));
		faces = { ...faces, [target]: found };
	}
	const named = (account: OtherAccount) => faces[account.did]?.name || (account.handle ? '@' + account.handle : 'that account');

	function load() {
		failure = undefined;
		void face(did);
		void otherAccounts().then(found => { others = found; for (const account of found) void face(account.did); });
	}
	onMount(() => { load(); return auth.subscribe(() => { if (auth.getAuth().did !== did) return; load(); }); });

	async function selectAccount(account: OtherAccount) {
		switching = true;
		failure = undefined;
		try { await switchAccount(account.did); }
		catch (error) {
			const reason = error instanceof SwitchError ? error.reason : undefined;
			if (reason === 'signed-out') others = others.map(item => item.did === account.did ? { ...item, signedIn: false } : item);
			failure = { did: account.did, message: reason === 'signed-out'
				? `${named(account)} is signed out on this browser. sign in again, or remove it.`
				: reason === 'unreachable' ? `couldn’t reach ${named(account)}’s account host. try again.`
				: `couldn’t switch to ${named(account)}. try again.` };
		}
		finally { switching = false; }
	}

	async function signIn(account: OtherAccount) {
		switching = true;
		failure = undefined;
		try { await signBackIn(account, page.url.pathname + page.url.search); }
		catch { failure = { did: account.did, message: `couldn’t start signing in to ${named(account)}. try again.` }; switching = false; }
	}

	async function remove(account: OtherAccount) {
		others = others.filter(item => item.did !== account.did);
		if (failure?.did === account.did) failure = undefined;
		await forgetAccount(account.did);
	}

	async function signOut() {
		switching = true;
		const was = me?.name || (handle ? '@' + handle : 'your account');
		const still = await signOutHere().catch(() => false);
		forgetFace(did);
		if (still) { switching = false; toast.success(`signed out of ${was}`); return; }
		await goto(resolve('/'));
	}
</script>

<div class="card accounts" role="group" aria-label="your accounts">
	<div class="row current">
		<span class="avatar"><Artwork src={me?.avatar} fallbackIcon="user" eager /></span>
		<span class="who"><strong>{me?.name || (handle ? '@' + handle : 'your account')}</strong>{#if handle && me?.name}<small>@{handle}</small>{/if}</span>
		<span class="check" role="img" aria-label="current account"><Icon name="check" size={17} /></span>
	</div>
	{#each others as account (account.did)}
		{#if account.signedIn}
			<button type="button" class="row" disabled={switching} aria-label={`switch to ${named(account)}`} onclick={() => selectAccount(account)}>
				<span class="avatar"><Artwork src={faces[account.did]?.avatar} fallbackIcon="user" eager /></span>
				<span class="who"><strong>{named(account)}</strong><small>{account.handle && faces[account.did]?.name ? '@' + account.handle + ' · ' : ''}switch</small></span>
			</button>
		{:else}
			<div class="row signed-out">
				<span class="avatar"><Artwork src={faces[account.did]?.avatar} fallbackIcon="user" eager /></span>
				<span class="who"><strong>{named(account)}</strong><small>signed out · <button type="button" class="inline" disabled={switching} onclick={() => signIn(account)}>sign in</button></small></span>
				<button type="button" class="remove" disabled={switching} aria-label="Remove {named(account)} from this list" onclick={() => remove(account)}><Icon name="x" size={16} /></button>
			</div>
		{/if}
		{#if failure?.did === account.did}<p class="failure" role="alert">{failure.message}</p>{/if}
	{/each}
	<a class="row" href={resolve('/login') + '?addAccount=1&return_to=%2Fsettings'}><span class="avatar plus"><Icon name="plus" size={17} /></span><span class="who"><strong>add account</strong></span></a>
	{#if moderator}<a class="row" href={resolve('/(app)/moderation')}><span class="avatar plus"><Icon name="ph_flag" size={17} /></span><span class="who"><strong>moderation</strong><small>reports waiting for a decision</small></span></a>{/if}
	<button type="button" class="row out" disabled={switching} onclick={signOut}><Icon name="logout" size={19} /><span class="who"><strong>sign out</strong></span></button>
	<a class="row out" data-testid="delete-account" href={resolve('/(app)/delete-account')}><Icon name="trash" size={19} /><span class="who"><strong>delete account</strong><small>remove everything you’ve made on plyr.fm</small></span></a>
</div>

<style>
	.accounts { display: grid; padding: 0.25rem 0; }
	.row { display: flex; align-items: center; gap: 0.8rem; min-height: 3.5rem; padding: 0.55rem 1rem; margin: 0; border: 0; border-top: 1px solid var(--line); border-radius: 0; background: none; color: var(--text); text-align: start; font: inherit; }
	.row:first-child { border-top: 0; }
	:is(a, button).row:hover { background: var(--hover); text-decoration: none; }
	.avatar { width: 2.125rem; height: 2.125rem; flex: none; border-radius: 50%; overflow: hidden; }
	.avatar.plus { display: grid; place-items: center; color: var(--muted); border: 1px dashed var(--line); box-sizing: border-box; }
	.who { display: grid; flex: 1; min-width: 0; }
	.who :is(strong, small) { overflow: hidden; white-space: nowrap; text-overflow: ellipsis; }
	strong { font-weight: 600; }
	small { color: var(--muted); font-size: var(--t-13-6); }
	.check { display: flex; color: var(--accent); }
	.signed-out .avatar { filter: grayscale(1); opacity: 0.55; }
	.signed-out strong { color: var(--muted); }
	.inline { display: inline; min-height: 0; padding: 0; border: 0; background: none; color: var(--accent); font: inherit; font-weight: 650; }
	.inline:hover { text-decoration: underline; }
	.remove { flex: none; display: grid; place-items: center; min-width: 2.75rem; min-height: 2.75rem; padding: 0; border: 0; background: none; color: var(--muted); }
	.out { color: var(--danger, #e5534b); }
	.out strong { color: inherit; }
	.failure { margin: 0; padding: 0 1rem 0.6rem; color: var(--muted); font-size: var(--t-14); }
</style>
