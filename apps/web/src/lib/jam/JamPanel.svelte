<script lang="ts">
	import { onMount } from 'svelte';
	import { page } from '$app/state';
	import { whoCanJoin, type JamGuest } from '@plyr/next-core/jam-hosting';
	import { NEW_JAMS_RECORD } from '@plyr/next-core/jam-records';
	import { sayFailure } from '@plyr/next-core/plain-error';
	import { resolveHandle } from '@plyr/next-core/auth-state';
	import { auth, login } from '$lib/auth';
	import { faces, lookUp } from '$lib/account/faces.svelte';
	import { isJamDid, jamRoomPath } from '$lib/jam-room';
	import { player } from '$lib/player.svelte';
	import { shareLink } from '$lib/share';
	import { toast } from '$lib/toast.svelte';
	import AccountInput from '$lib/AccountInput.svelte';
	import Artwork from '$lib/ui/Artwork.svelte';
	import Icon from '$lib/ui/Icon.svelte';
	import { hostedJam } from './hosting.svelte';

	// `adding`: a live jam opens on sending its link; letting people in is a step away
	let { adding = $bindable(false), left }: { adding?: boolean; left?: () => void } = $props();
	let account = $state.raw(auth.getAuth());
	let handle = $state('');
	let busy = $state('');
	// the person just picked, shown while they are being let in
	let picked = $state.raw<JamGuest>();
	const jam = $derived(player.jam);
	const hosting = $derived(!!jam && jam.host === account.did);
	const mine = $derived(jam && hosting ? hostedJam(jam) : undefined);
	const here = $derived(page.url.pathname + page.url.search);
	onMount(() => auth.subscribe(() => { account = auth.getAuth(); }));
	$effect(() => { if (jam && !hosting) lookUp(jam.host); });

	async function run(doing: string, action: () => Promise<void>, failed: string) {
		if (busy) return;
		busy = doing;
		try { await action(); }
		catch (error) { toast.error(sayFailure(error, failed)); }
		finally { busy = ''; picked = undefined; }
	}

	function invite(guest: JamGuest) {
		if (busy) return;
		picked = guest;
		handle = '';
		return run(guest.did, async () => {
			const { startJam, inviteToJam } = await import('./session');
			try { await (jam ? inviteToJam(jam.key, guest) : startJam({ guest })); }
			catch (error) { handle = guest.handle; throw error; }
			adding = false;
		}, `couldn’t invite ${guest.name}. try again.`);
	}

	async function typed() {
		const name = handle.trim().replace(/^@/, '');
		if (!name) return;
		const did = isJamDid(name) ? name : await resolveHandle(name).catch(() => undefined);
		if (typeof did !== 'string' || !isJamDid(did)) { toast.error('couldn’t find that account. check the handle.'); return; }
		await invite({ did, name: '@' + name, handle: name });
	}

	function setPublic(open: boolean) {
		return run('public', async () => {
			const { startJam, openJam } = await import('./session');
			if (jam) await openJam(jam.key, open);
			else await startJam({ open });
			adding = false;
		}, jam ? 'couldn’t change who can join. try again.' : 'couldn’t start the jam. try again.');
	}
</script>

<div class="jam">
	{#if !account.did}
		<p>hear the same thing at the same time.</p>
		<a class="hero-pill primary" href={'/login?return_to=' + encodeURIComponent(here)}>sign in to start a jam</a>
	{:else if !account.jamSpace || !jam && NEW_JAMS_RECORD && !account.jamRecords}
		<p>allow plyr.fm to create and join jams with this account.</p>
		<button class="hero-pill primary" type="button" onclick={() => run('grant', () => login(account.did!, false, here), 'couldn’t open sign-in. try again.')}>allow jams</button>
	{:else if !jam || adding}
		<form onsubmit={event => { event.preventDefault(); void typed(); }}>
			<AccountInput prefix="jam-guest" placeholder="invite someone" bind:value={handle} disabled={!!busy} onpick={actor => { if (isJamDid(actor.did)) void invite({ did: actor.did, name: actor.displayName || '@' + actor.handle, handle: actor.handle, avatar: actor.avatar }); }} />
		</form>
		{#if picked}
			<div class="row" role="status">
				<span class="glyph"><Artwork src={picked.avatar} fallbackIcon="user" eager /></span>
				<span class="truncate">inviting {picked.name}…</span>
			</div>
		{:else if !handle.trim()}
			<button class="row" type="button" disabled={!!busy} onclick={() => setPublic(!mine?.open)}>
				<span class="glyph"><Icon name="link" size={18} /></span>
				<span>{busy === 'public' ? 'one moment…' : !jam ? 'start a public jam' : mine?.open ? 'make it invite only' : 'let anyone with the link join'}</span>
			</button>
		{/if}
	{:else}
		<div class="now">
			{#if !hosting}<span class="faces"><span><Artwork src={faces[jam.host]?.avatar} fallbackIcon="user" eager /></span></span>
			{:else if mine?.guests.length && !mine.open}<span class="faces" aria-hidden="true">{#each mine.guests.slice(0, 4) as guest (guest.did)}<span><Artwork src={guest.avatar} fallbackIcon="user" eager /></span>{/each}</span>{/if}
			<p role="status">{!jam.state ? hosting ? 'starting the jam…' : 'joining the jam…' : mine ? whoCanJoin(mine) : `${faces[jam.host]?.name ?? 'the host'} is hosting`}</p>
		</div>
		{#if hosting}<button class="hero-pill primary" type="button" disabled={!jam.state} onclick={() => shareLink('jam on plyr.fm', jamRoomPath(jam.host, jam.key), 'jam link copied')}>send the link</button>{/if}
		<div class="quiet">
			{#if hosting}<button type="button" onclick={() => { adding = true; }}>invite someone</button>{/if}
			<button type="button" onclick={() => { player.leaveJam(); left?.(); }}>leave jam</button>
		</div>
	{/if}
</div>

<style>
	.jam { display: grid; gap: 0.75rem; }
	p { color: var(--muted); }
	.row { display: flex; align-items: center; gap: 0.65rem; min-height: 3.5rem; margin-inline: -0.65rem; padding: 0.45rem 0.65rem; border: 0; border-radius: 0.75rem; background: none; color: var(--text); font: inherit; font-weight: 650; text-align: start; }
	button.row { cursor: pointer; }
	button.row:hover:not(:disabled) { background: var(--hover); }
	.glyph { display: grid; place-items: center; flex: none; width: 2.25rem; height: 2.25rem; border-radius: 50%; overflow: hidden; background: var(--hover); }
	.now { display: flex; align-items: center; gap: 0.75rem; min-height: 2.75rem; }
	.faces { display: flex; }
	.faces > span { width: 2.5rem; height: 2.5rem; border-radius: 50%; overflow: hidden; }
	.faces > span + span { margin-left: -0.75rem; box-shadow: 0 0 0 2px var(--surface); }
	.quiet { display: flex; justify-content: space-between; margin-inline: -0.5rem; }
	.quiet button { min-height: 2.75rem; padding: 0 0.5rem; border: 0; background: none; color: var(--muted); font: inherit; font-size: var(--t-14); cursor: pointer; }
	.quiet button:hover { color: var(--text); }
</style>
