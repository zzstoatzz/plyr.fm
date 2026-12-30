<script lang="ts">
	import { tick } from 'svelte';
	import { goto } from '$app/navigation';
	import { jamRoomPath } from '$lib/jam-room';
	import { player } from '$lib/player.svelte';
	import Icon from '$lib/ui/Icon.svelte';
	import JamSheet from './JamSheet.svelte';

	// `toStart`: only the way to start one, where the page has its own way back to a jam that's on. the sheet stays, it's still open then
	let { size, toStart = false }: { size?: number; toStart?: boolean } = $props();
	let sheet = $state<JamSheet>();
	let opened = $state(false);
	async function show() {
		if (player.jam) { void goto(jamRoomPath(player.jam.host, player.jam.key)); return; }
		opened = true; await tick(); sheet?.show();
	}
</script>

{#if !(toStart && player.jam)}<button class="icon-button" class:live={!!player.jam} type="button" aria-label={player.jam ? 'Open jam' : 'Start a jam'} title={player.jam ? 'open jam' : 'start a jam'} onclick={show}><Icon name={player.jam ? 'users' : 'users_plus'} {size} /></button>{/if}
{#if opened}<JamSheet bind:this={sheet} />{/if}

<style>
	.live { color: var(--accent); }
</style>
