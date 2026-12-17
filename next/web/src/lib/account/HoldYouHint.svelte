<script lang="ts">
	import Coachmark from '$lib/Coachmark.svelte';
	import { oneTimeHint } from '$lib/hints.svelte';

	// phones only: teaches that holding the you tab opens your accounts
	const hint = oneTimeHint('you-tab.hold');
</script>

{#if !hint.seen}<div class="hold-hint"><Coachmark dismiss={hint.dismiss} testid="you-tab-hint">hold the you tab to switch accounts or sign out</Coachmark></div>{/if}

<style>
	.hold-hint { display: none; }
	@media (max-width: 720px) { .hold-hint { display: grid; min-height: 3rem; margin-top: 1rem; } }
</style>
