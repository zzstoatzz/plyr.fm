<script lang="ts">
	import { plainMessage } from '@plyr/next-core/plain-error';
	import { onMount } from 'svelte';
	import { auth } from '$lib/auth';
	import { setBlocked } from '$lib/blocked-accounts';
	import { blocks } from '$lib/blocks.svelte';
	import { toast } from '$lib/toast.svelte';
	import Icon from '$lib/ui/Icon.svelte';

	/** block or unblock an account from a menu, as the iOS app does; nothing for your own account or when signed out */
	let { did, name, done, round = false }: { did: string; name: string; done?: () => void; round?: boolean } = $props();
	let account = $state.raw(auth.getAuth());
	onMount(() => auth.subscribe(() => { account = auth.getAuth(); }));
	let busy = $state(false);
	const blocked = $derived(blocks.has(did));
	async function toggle() {
		const block = !blocked;
		busy = true;
		done?.();
		try {
			await setBlocked(did, block);
			toast.info(block ? `blocked ${name}. you won’t see their tracks or comments.` : `unblocked ${name}`, 4000);
		} catch (failure) {
			toast.error(plainMessage(failure) ?? `couldn’t ${block ? 'block' : 'unblock'} ${name}. try again.`);
		} finally {
			busy = false;
		}
	}
</script>

{#if account.did && account.did !== did}
	{#if round}<button class="hero-round" type="button" data-testid="block-account" aria-label={blocked ? `Unblock ${name}` : `Block ${name}`} disabled={busy} onclick={toggle}><Icon name="block" /></button>
	{:else}<button class="text-button" type="button" data-testid="block-account" disabled={busy} onclick={toggle}><Icon name="block" size={18} />{blocked ? `unblock ${name}` : `block ${name}`}</button>{/if}
{/if}
