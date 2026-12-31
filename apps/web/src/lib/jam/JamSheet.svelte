<script lang="ts">
	import { onMount } from 'svelte';
	import { auth } from '$lib/auth';
	import { player } from '$lib/player.svelte';
	import Sheet from '$lib/ui/Sheet.svelte';
	import JamPanel from './JamPanel.svelte';

	let sheet: Sheet;
	let did = $state(auth.getAuth().did);
	let starting = $state('');
	onMount(() => auth.subscribe(() => { did = auth.getAuth().did; }));
	export function show() { sheet.show(); }
</script>

<Sheet bind:this={sheet} title={!player.jam ? starting ? 'your jam' : 'start a jam' : player.jam.host === did ? 'your jam' : 'you’re in a jam'}>
	<div class="body"><JamPanel bind:starting left={() => sheet.close()} /></div>
</Sheet>

<style>
	.body { padding: 0.25rem 1.25rem 0.5rem; overflow-y: auto; }
</style>
