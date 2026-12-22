<script lang="ts">
	import { setBlocked } from '$lib/blocked-accounts';
	import { toast } from '$lib/toast.svelte';

	/** what stands in for a blocked account's things: says so, and offers the way back, as in the iOS app */
	let { did, name }: { did: string; name: string } = $props();
</script>

<div class="blocked" data-testid="blocked-notice">
	<p role="status">you blocked {name}. their tracks and comments stay hidden for you.</p>
	<button class="text-button" type="button" onclick={() => void setBlocked(did, false).catch(() => toast.error(`couldn’t unblock ${name}. try again.`))}>unblock {name}</button>
</div>

<style>
	.blocked { display: grid; gap: 0.6rem; justify-items: start; padding-block: 1rem; color: var(--muted); }
</style>
