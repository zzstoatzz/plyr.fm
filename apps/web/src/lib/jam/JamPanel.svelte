<script lang="ts">
	import { onMount } from 'svelte';
	import { page } from '$app/state';
	import { linkIsFor, whoCanJoin, type JamGuest } from '@plyr/next-core/jam-hosting';
	import { NEW_JAMS_RECORD } from '@plyr/next-core/jam-records';
	import { sayFailure } from '@plyr/next-core/plain-error';
	import { resolveHandle } from '@plyr/next-core/auth-state';
	import { auth, login } from '$lib/auth';
	import { faces, lookUp } from '$lib/account/faces.svelte';
	import { isJamDid, jamRoomPath } from '$lib/jam-room';
	import { player } from '$lib/player.svelte';
	import { copyText, shareLink, sharesWithSheet } from '$lib/share';
	import { toast } from '$lib/toast.svelte';
	import AccountInput from '$lib/AccountInput.svelte';
	import Artwork from '$lib/ui/Artwork.svelte';
	import CopyLink from '$lib/ui/CopyLink.svelte';
	import Icon from '$lib/ui/Icon.svelte';
	import { hostedJam } from './hosting.svelte';

	let { left, starting = $bindable('') }: { left?: () => void; /** the key of the jam being started */ starting?: string } = $props();
	let account = $state.raw(auth.getAuth());
	let handle = $state('');
	let busy = $state('');
	// the person just picked, shown while they are being let in
	let picked = $state.raw<JamGuest>();
	/** true once the link is in the clipboard, false when someone asked for it and it wouldn't go */
	let copied = $state<boolean>();
	const jam = $derived(player.jam);
	const hosting = $derived(!!jam && jam.host === account.did);
	const mine = $derived(jam && hosting ? hostedJam(jam) : undefined);
	const linkTo = (host: string, key: string) => new URL(jamRoomPath(host, key), location.origin).href;
	const link = $derived(jam ? linkTo(jam.host, jam.key) : starting ? linkTo(account.did!, starting) : '');
	const here = $derived(page.url.pathname + page.url.search);
	const sheet = sharesWithSheet();
	onMount(() => auth.subscribe(() => { account = auth.getAuth(); }));
	$effect(() => { if (jam && !hosting) lookUp(jam.host); });

	async function run(doing: string, action: () => Promise<void>, failed: string) {
		busy = doing;
		try { await action(); return true; }
		catch (error) { copied = undefined; toast.error(sayFailure(error, failed)); return false; }
		finally { busy = ''; picked = undefined; starting = ''; }
	}

	/** Starts the jam, or lets more people into it. The link is copied first: that only works inside the tap. */
	async function letIn(who: { open?: boolean; guest?: JamGuest }, failed: string) {
		if (busy) return false;
		busy = 'letting in';
		const key = jam?.key ?? crypto.randomUUID();
		if (!jam) starting = key;
		const copying = copyText(linkTo(account.did!, key)).then(worked => { if (busy) copied = worked || undefined; });
		return run(who.guest?.did ?? 'public', async () => {
			const { startJam, inviteToJam, openJam } = await import('./session');
			if (!jam) await startJam(key, who);
			else if (who.guest) await inviteToJam(key, who.guest);
			else await openJam(key, true);
			await copying;
		}, failed);
	}

	async function invite(guest: JamGuest) {
		if (busy) return;
		picked = guest;
		handle = '';
		if (!await letIn({ guest }, `couldn’t invite ${guest.name}. try again.`)) handle = guest.handle;
	}

	async function typed() {
		const name = handle.trim().replace(/^@/, '');
		if (!name || busy) return;
		const did = isJamDid(name) ? name : await resolveHandle(name).catch(() => undefined);
		if (typeof did !== 'string' || !isJamDid(did)) { toast.error('couldn’t find that account. check the handle.'); return; }
		await invite({ did, name: '@' + name, handle: name });
	}

	const goPublic = () => letIn({ open: true }, jam ? 'couldn’t change who can join. try again.' : 'couldn’t start the jam, so its link won’t work. try again.');
	function goPrivate() {
		if (busy || !jam) return;
		const { key } = jam;
		copied = undefined;
		void run('private', async () => { const { openJam } = await import('./session'); await openJam(key, false); }, 'couldn’t change who can join. try again.');
	}
</script>

{#snippet who()}
	<form onsubmit={event => { event.preventDefault(); void typed(); }}>
		<AccountInput prefix="jam-guest" placeholder="invite someone" bind:value={handle} disabled={!!busy} onpick={actor => { if (isJamDid(actor.did)) void invite({ did: actor.did, name: actor.displayName || '@' + actor.handle, handle: actor.handle, avatar: actor.avatar }); }} />
	</form>
{/snippet}

<div class="jam">
	{#if !account.did}
		<p>hear the same thing at the same time.</p>
		<a class="hero-pill primary" href={'/login?return_to=' + encodeURIComponent(here)}>sign in to start a jam</a>
	{:else if !account.jamSpace || !jam && NEW_JAMS_RECORD && !account.jamRecords}
		<p>allow plyr.fm to create and join jams with this account.</p>
		<button class="hero-pill primary" type="button" onclick={() => run('grant', () => login(account.did!, false, here), 'couldn’t open sign-in. try again.')}>allow jams</button>
	{:else if !jam && !starting}
		{@render who()}
		{#if !handle.trim()}
			<button class="row" type="button" disabled={!!busy} onclick={goPublic}>
				<span class="glyph"><Icon name="link" size={18} /></span>
				<span class="two">start a public jam<small>copies its link, for anyone you send it to</small></span>
			</button>
		{/if}
	{:else}
		<div class="now">
			{#if jam && !hosting}<span class="faces"><span><Artwork src={faces[jam.host]?.avatar} fallbackIcon="user" eager /></span></span>
			{:else if picked && !copied}<span class="faces" aria-hidden="true"><span><Artwork src={picked.avatar} fallbackIcon="user" eager /></span></span>
			{:else if mine?.guests.length && !mine.open && !copied}<span class="faces" aria-hidden="true">{#each mine.guests.slice(0, 4) as guest (guest.did)}<span><Artwork src={guest.avatar} fallbackIcon="user" eager /></span>{/each}</span>{/if}
			{#if copied}<span class="tick"><Icon name="done" size={20} /></span>{/if}
			<p role="status">{#if copied}<strong>link copied</strong>{linkIsFor(jam?.state && !picked ? mine : undefined)}
				{:else}{jam && !hosting ? jam.state ? `${faces[jam.host]?.name ?? 'the host'} is hosting` : 'joining the jam…' : picked ? `inviting ${picked.name}…` : !jam?.state ? 'starting the jam…' : mine ? whoCanJoin(mine) : ''}{/if}</p>
		</div>
		{#if !jam || hosting}
			<div class="send">
				<CopyLink url={link} primary={!sheet && !copied} again={copied} onresult={worked => { copied = worked; }} />
				{#if sheet}<button class="hero-pill primary" type="button" disabled={!jam?.state} onclick={() => shareLink('jam on plyr.fm', link)}><Icon name="share" size={18} />send the link</button>{/if}
			</div>
			{#if copied === false}
				<label class="by-hand">couldn’t copy it here. it’s this one:<input readonly value={link} onfocus={event => event.currentTarget.select()} /></label>
			{/if}
			{@render who()}
		{/if}
		<div class="quiet">
			{#if hosting}<button type="button" disabled={!!busy} onclick={mine?.open ? goPrivate : goPublic}>{mine?.open ? 'make it invite only' : 'let anyone with the link join'}</button>{/if}
			{#if jam}<button type="button" onclick={() => { player.leaveJam(); left?.(); }}>leave jam</button>{/if}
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
	.two { display: grid; line-height: 1.3; }
	small { color: var(--muted); font-size: var(--t-14); font-weight: 500; }
	.send { display: grid; grid-auto-flow: column; grid-auto-columns: minmax(0, 1fr); gap: 0.5rem; }
	.by-hand { display: grid; gap: 0.4rem; color: var(--muted); font-size: var(--t-14); }
	.by-hand input { min-width: 0; padding: 0.7rem 0.8rem; border: 1px solid var(--line); border-radius: 0.6rem; background: var(--hover); color: var(--text); font: inherit; font-size: var(--t-16); text-overflow: ellipsis; }
	.now { display: flex; align-items: center; gap: 0.75rem; min-height: 2.75rem; }
	strong { display: block; color: var(--text); font-weight: 700; }
	.tick { display: grid; place-items: center; flex: none; width: 2.5rem; height: 2.5rem; border-radius: 50%; background: var(--accent); color: var(--on-accent); }
	.faces { display: flex; }
	.faces > span { width: 2.5rem; height: 2.5rem; border-radius: 50%; overflow: hidden; }
	.faces > span + span { margin-left: -0.75rem; box-shadow: 0 0 0 2px var(--surface); }
	.quiet { display: flex; justify-content: space-between; margin-inline: -0.5rem; }
	.quiet button { min-height: 2.75rem; padding: 0 0.5rem; border: 0; background: none; color: var(--muted); font: inherit; font-size: var(--t-14); cursor: pointer; }
	.quiet button:hover { color: var(--text); }
</style>
