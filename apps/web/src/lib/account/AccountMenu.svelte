<script lang="ts" module>
	import type { OtherAccount as Known } from '$lib/auth';
	// what the last open found, so the menu opens with it instead of growing once the store answers
	let lastOthers: Known[] = [];
</script>

<script lang="ts">
	import { onMount, tick } from 'svelte';
	import { sayFailure } from '@plyr/next-core/plain-error';
	import { goto } from '$app/navigation';
	import { page } from '$app/state';
	import { resolve } from '$app/paths';
	import { auth, forgetAccount, login, otherAccounts, signBackIn, signOutEverywhere, signOutHere, switchAccount, SwitchError, type OtherAccount } from '$lib/auth';
	import { faces, forgetFace, forgetFaces, lookUp } from './faces.svelte';
	import { toast } from '$lib/toast.svelte';
	import AccountInput from '$lib/AccountInput.svelte';
	import { previewSignIn, typedAccount } from './sign-in-preview.svelte';
	import Artwork from '$lib/ui/Artwork.svelte';
	import Icon from '$lib/ui/Icon.svelte';

	// the quick account menu: your page, the other accounts on this browser, adding one, signing out.
	// the sidebar shows it in a popover, the you page in a sheet (which leaves out "your page")
	let { close, showYou = true }: { close: () => void; showYou?: boolean } = $props();
	let account = $state.raw(auth.getAuth());
	let others = $state.raw<OtherAccount[]>(lastOthers);
	let switching = $state(false);
	let adding = $state(false);
	let leaving = $state(false);
	let busy = $state(false);
	let handle = $state('');
	const lookup = previewSignIn(() => typedAccount(handle));
	const addHost = $derived(lookup.current?.sign_in_host);
	let failure = $state.raw<{ did: string; message: string }>();
	let addFailure = $state('');
	let form = $state<HTMLFormElement>();

	const did = $derived(account.did);
	const named = (target: { did: string; handle: string | null }) => faces[target.did]?.name || (target.handle ? '@' + target.handle : 'that account');
	const me = $derived(did ? named({ did, handle: account.handle }) : '');
	const next = $derived(others.find(item => item.signedIn));
	const here = $derived(page.url.pathname + page.url.search);

	function load() {
		failure = undefined;
		if (did) lookUp(did);
		void otherAccounts().then(found => { others = lastOthers = found; for (const item of found) lookUp(item.did); });
	}
	onMount(() => {
		load();
		return auth.subscribe(() => {
			const now = auth.getAuth();
			if (now.did === account.did && now.handle === account.handle) return;
			account = now;
			load();
		});
	});

	async function openAdding() {
		adding = true;
		addFailure = '';
		await tick();
		form?.querySelector('input')?.focus();
	}

	async function select(target: OtherAccount) {
		busy = true;
		failure = undefined;
		try {
			await switchAccount(target.did);
			close();
		} catch (error) {
			const reason = error instanceof SwitchError ? error.reason : undefined;
			if (reason === 'signed-out') others = others.map(item => item.did === target.did ? { ...item, signedIn: false } : item);
			failure = { did: target.did, message: reason === 'signed-out'
				? `${named(target)} is signed out here. sign in again, or remove it.`
				: reason === 'unreachable' ? `couldn’t reach ${named(target)}’s account host. try again.`
				: `couldn’t switch to ${named(target)}. try again.` };
		} finally { busy = false; }
	}

	async function signIn(target: OtherAccount) {
		busy = true;
		failure = undefined;
		try { await signBackIn(target, here); }
		catch (error) { failure = { did: target.did, message: sayFailure(error, `couldn’t start signing in to ${named(target)}. try again.`) }; busy = false; }
	}

	async function remove(target: OtherAccount) {
		others = lastOthers = others.filter(item => item.did !== target.did);
		if (failure?.did === target.did) failure = undefined;
		forgetFace(target.did);
		await forgetAccount(target.did);
	}

	async function add(value: string) {
		const identifier = typedAccount(value);
		if (!identifier || busy) return;
		busy = true;
		addFailure = '';
		try { await login(identifier, false, here, true); }
		catch (error) { addFailure = sayFailure(error, 'couldn’t find that account. check the handle and try again.'); busy = false; }
	}

	async function signOutOfThis() {
		const was = me;
		const leaving = did;
		busy = true;
		const still = await signOutHere().catch(() => false);
		busy = false;
		if (leaving) forgetFace(leaving);
		lastOthers = [];
		close();
		if (still) { toast.success(`signed out of ${was}`); return; }
		await goto(resolve('/'));
	}

	async function signOutOfAll() {
		busy = true;
		await signOutEverywhere().catch(() => undefined);
		busy = false;
		forgetFaces();
		lastOthers = [];
		close();
		await goto(resolve('/'));
	}

	function leave() {
		if (others.length) { leaving = !leaving; return; }
		void signOutOfThis();
	}
</script>

<svelte:window onpageshow={event => { if (event.persisted) busy = false; }} />

{#snippet face(target: string, size = 'avatar')}
	<span class={size}><Artwork src={faces[target]?.avatar} fallbackIcon="user" eager /></span>
{/snippet}

{#snippet addForm()}
	<form class="add" bind:this={form} onsubmit={event => { event.preventDefault(); void add(handle); }}>
		<label for="add-account-handle">add account</label>
		<AccountInput prefix="add-account" bind:value={handle} disabled={busy} />
		<button class="go" type="submit" disabled={busy || !handle.trim()}>{busy ? (addHost ? `taking you to ${addHost}…` : '…') : addHost ? `continue at ${addHost}` : 'continue'}</button>
		{#if addFailure}<p class="failure" role="alert">{addFailure}</p>{/if}
		<a class="hint" href={resolve('/(app)/login') + '?' + new URLSearchParams({ addAccount: '1', create: '1', return_to: here })} onclick={close}><strong>create an account</strong></a>
	</form>
{/snippet}

<div class="menu" role="group" aria-label="your accounts">
	{#if showYou && did}
		<a class="row you" href={resolve('/(app)/portal')} onclick={close}>
			{@render face(did, 'avatar big')}
			<span class="who"><strong>{me}</strong><small>your page</small></span>
			<Icon name="chevron" size={15} />
		</a>
		<hr />
	{/if}

	{#if others.length}
		<button type="button" class="row" class:open={switching} aria-expanded={switching} onclick={() => { switching = !switching; }}>
			<span class="slot"><Icon name="users" size={18} /></span>
			<span class="label">switch account</span>
			<span class="stack" aria-hidden="true">{#each others.slice(0, 3) as item (item.did)}<span class:dim={!item.signedIn}><Artwork src={faces[item.did]?.avatar} fallbackIcon="user" eager /></span>{/each}</span>
			<span class="turn"><Icon name="down" size={16} /></span>
		</button>
		{#if switching}
			<div class="nested">
				{#each others as item (item.did)}
					{#if item.signedIn}
						<button type="button" class="row" disabled={busy} aria-label={`switch to ${named(item)}`} onclick={() => select(item)}>
							{@render face(item.did)}
							<span class="who"><strong>{named(item)}</strong>{#if item.handle && faces[item.did]?.name}<small>@{item.handle}</small>{/if}</span>
						</button>
					{:else}
						<div class="row signed-out">
							{@render face(item.did)}
							<span class="who"><strong>{named(item)}</strong><small>signed out here · <button type="button" class="inline" disabled={busy} onclick={() => signIn(item)}>sign in</button></small></span>
							<button type="button" class="remove" disabled={busy} aria-label={`remove ${named(item)} from this list`} onclick={() => remove(item)}><Icon name="remove" size={15} /></button>
						</div>
					{/if}
					{#if failure?.did === item.did}<p class="failure" role="alert">{failure.message}</p>{/if}
				{/each}
				{#if adding}{@render addForm()}{:else}
					<button type="button" class="row" onclick={openAdding}><span class="slot"><Icon name="add" size={18} /></span><span class="label">add account</span></button>
				{/if}
			</div>
		{/if}
	{:else if adding}
		{@render addForm()}
	{:else}
		<button type="button" class="row" onclick={openAdding}><span class="slot"><Icon name="add" size={18} /></span><span class="label">add account</span></button>
	{/if}

	<button type="button" class="row out" class:open={leaving} disabled={busy} aria-expanded={others.length ? leaving : undefined} onclick={leave}>
		<span class="slot"><Icon name="logout" size={18} /></span>
		<span class="label">sign out</span>
		{#if others.length}<span class="turn"><Icon name="down" size={16} /></span>{/if}
	</button>
	{#if leaving}
		<div class="nested">
			<button type="button" class="row out" disabled={busy} onclick={signOutOfThis}>
				{#if did}{@render face(did)}{/if}
				<span class="who"><strong>sign out of {me}</strong>{#if next}<small>you’ll keep going as {named(next)}</small>{/if}</span>
			</button>
			<button type="button" class="row out" disabled={busy} onclick={signOutOfAll}>
				<span class="slot"><Icon name="users" size={18} /></span>
				<span class="who"><strong>sign out of every account</strong><small>on this browser</small></span>
			</button>
		</div>
	{/if}
</div>

<style>
	.menu { -webkit-user-select: none; user-select: none; -webkit-touch-callout: none; display: flex; flex-direction: column; gap: 1px; }
	.row { display: flex; align-items: center; gap: 0.7rem; width: 100%; min-height: 2.75rem; padding: 0.4rem 0.6rem; box-sizing: border-box; border: 0; border-radius: 0.6rem; background: none; color: var(--text); font: inherit; font-size: var(--t-14); text-align: start; text-decoration: none; cursor: pointer; }
	:is(a, button).row:hover, .row.open { background: var(--hover); text-decoration: none; }
	.row :global(svg) { flex: none; color: var(--muted); }
	.you :global(svg) { margin-inline-start: auto; }
	.slot { display: grid; place-items: center; width: 1.875rem; flex: none; }
	.label { flex: 1; }
	.avatar { width: 1.875rem; height: 1.875rem; flex: none; border-radius: 50%; overflow: hidden; }
	.avatar.big { width: 2.125rem; height: 2.125rem; }
	.who { display: grid; flex: 1; min-width: 0; line-height: 1.2; }
	.who :is(strong, small) { overflow: hidden; white-space: nowrap; text-overflow: ellipsis; }
	strong { font-weight: 650; }
	small { color: var(--muted); font-size: var(--t-12-8); }
	hr { margin: 0.25rem 0.4rem; border: 0; border-top: 1px solid var(--line); }
	.stack { display: flex; }
	.stack > span { width: 1.125rem; height: 1.125rem; border-radius: 50%; overflow: hidden; box-shadow: 0 0 0 2px var(--surface); }
	.stack > span + span { margin-inline-start: -0.375rem; }
	.stack .dim, .signed-out .avatar { filter: grayscale(1); opacity: 0.55; }
	.row.open .stack > span { box-shadow: 0 0 0 2px var(--hover); }
	.turn { display: flex; transition: transform var(--spring-snap-ms) var(--spring-snap); }
	.open .turn { transform: rotate(180deg); }
	.nested { display: flex; flex-direction: column; gap: 1px; margin: 0.15rem 0 0.25rem 0.6rem; padding-inline-start: 0.2rem; border-inline-start: 2px solid var(--line); }
	.signed-out strong { color: var(--muted); }
	.inline { display: inline; min-height: 0; padding: 0; border: 0; background: none; color: var(--accent); font: inherit; font-weight: 650; cursor: pointer; }
	.inline:hover { text-decoration: underline; }
	.remove { display: grid; place-items: center; width: 2rem; height: 2rem; flex: none; padding: 0; border: 0; border-radius: 0.5rem; background: none; color: var(--muted); cursor: pointer; }
	.remove:hover { background: var(--raised); }
	.out, .out :global(svg), .out strong { color: var(--danger); }
	.failure { margin: 0; padding: 0 0.6rem 0.4rem; color: var(--muted); font-size: var(--t-13-6); }
	.add { display: grid; gap: 0.45rem; padding: 0.35rem 0.6rem 0.6rem; }
	.add label { color: var(--muted); font-size: var(--t-12-8); }
	.go { min-height: 2.75rem; padding: 0 0.85rem; border: 0; border-radius: 0.6rem; background: var(--accent); color: var(--on-accent); font: inherit; font-size: var(--t-14); font-weight: 650; cursor: pointer; }
	.go:disabled { opacity: 0.6; cursor: default; }
	.hint { color: var(--muted); font-size: var(--t-12-8); text-decoration: none; }
	.hint strong { color: var(--accent); }
</style>
