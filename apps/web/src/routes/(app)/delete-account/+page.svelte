<script lang="ts">
	import { onMount } from 'svelte';
	import { goto } from '$app/navigation';
	import { resolve } from '$app/paths';
	import { eraseRecords, erasureOrder } from '@plyr/next-core/erase-account';
	import { plainMessage } from '@plyr/next-core/plain-error';
	import { auth, logout } from '$lib/auth';
	import { authConfig } from '$lib/auth-config';
	import { toast } from '$lib/toast.svelte';
	import Icon from '$lib/ui/Icon.svelte';
	import Loading from '$lib/ui/Loading.svelte';

	// Deleting a plyr.fm account, as in the iOS app: every plyr.fm record in the listener's own account goes,
	// then this browser signs out. The account itself belongs to its host and other apps.
	let account = $state.raw(auth.getAuth());
	onMount(() => auth.subscribe(() => { account = auth.getAuth(); }));
	let confirming = $state(false);
	let deleted = $state<number>();
	let error = $state('');
	const busy = $derived(deleted !== undefined && !error);

	async function erase() {
		const { did, rpc } = auth.getAuth();
		if (!did || !rpc) return;
		error = '';
		deleted = 0;
		try {
			if (auth.getAuth().playlistSpaces) await import('$lib/collections/only-you').then(({ playlistSpace }) => playlistSpace(auth.getAuth()).deleteAll());
			await eraseRecords(rpc, did, erasureOrder(authConfig.NSID), count => { deleted = count; });
			await logout().catch(() => {});
			toast.success('your plyr.fm account is deleted.', 6000);
			await goto(resolve('/'));
		} catch (failure) {
			const reason = plainMessage(failure);
			error = `deleting stopped partway${reason ? ` (${reason.replace(/\.$/, '')})` : ''}. try again to finish.`;
		}
	}
</script>

<svelte:head><title>delete account · plyr.fm</title></svelte:head>

<section class="page-content delete-account" data-testid="delete-account-page">
	<header>
		<h1>delete account</h1>
		<a class="icon-button" href={resolve('/(app)/settings')} aria-label="Close"><Icon name="close" /></a>
	</header>
	{#if !account.ready}
		<Loading label="loading account" inline />
	{:else if !account.did}
		<p class="state">you’re signed out. sign in to delete your plyr.fm account.</p>
		<a class="text-button" href="/login?return_to=%2Fdelete-account">sign in</a>
	{:else}
		<p>this deletes your plyr.fm account: your tracks, albums, playlists, likes, comments and settings come off plyr.fm for good. it can’t be undone.</p>
		<p class="subtle">your @{account.handle ?? 'handle'} login stays with whoever hosts it, since other apps may use it too. to delete that as well, ask your host after this.</p>
		<div class="actions">
			{#if !confirming}
				<button class="danger" type="button" onclick={() => { confirming = true; }}>delete my plyr.fm account</button>
			{:else}
				<p role="status">are you sure? everything you made on plyr.fm will be gone.</p>
				<button class="danger primary" type="button" disabled={busy} onclick={() => void erase()}>{busy ? `deleting… ${deleted}` : error ? 'try again' : 'yes, delete everything'}</button>
				{#if !busy}<button class="text-button" type="button" onclick={() => { confirming = false; }}>keep my account</button>{/if}
			{/if}
			{#if error}<p role="alert">{error}</p>{/if}
		</div>
	{/if}
</section>

<style>
	.delete-account { max-width: 40rem; display: grid; gap: 1rem; }
	header { display: flex; align-items: center; justify-content: space-between; }
	.actions { display: grid; gap: 0.75rem; justify-items: start; }
	.danger { min-height: 2.75rem; padding: 0 1.1rem; border: 1.5px solid var(--danger, #e5534b); border-radius: 999px; background: none; color: var(--danger, #e5534b); font-weight: 650; }
	.danger.primary { background: var(--danger, #e5534b); color: white; }
	.danger:disabled { opacity: 0.7; }
</style>
