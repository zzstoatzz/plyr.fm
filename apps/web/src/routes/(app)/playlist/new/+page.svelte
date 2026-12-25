<script lang="ts">
	import { onMount } from 'svelte';
	import { auth } from '$lib/auth';
	import NewPlaylist from '$lib/collections/NewPlaylist.svelte';
	import Loading from '$lib/ui/Loading.svelte';
	import SignInPrompt from '$lib/ui/SignInPrompt.svelte';

	let account = $state.raw(auth.getAuth());
	onMount(() => auth.subscribe(() => { account = auth.getAuth(); }));
</script>

<svelte:head><title>new playlist · plyr.fm</title></svelte:head>
{#if !account.ready}
	<Loading label="loading account" page />
{:else if account.did && account.rpc}
	{#key account.rpc}<NewPlaylist {account} did={account.did} />{/key}
{:else}
	<section class="page-content">
		<h1>new playlist</h1>
		<SignInPrompt to="make a playlist" />
	</section>
{/if}
