<script lang="ts">
	import { onMount } from 'svelte';
	import { auth } from '$lib/auth';
	import NotificationList from '$lib/NotificationList.svelte';
	import Loading from '$lib/ui/Loading.svelte';
	import PageTitle from '$lib/ui/PageTitle.svelte';
	import SignInPrompt from '$lib/ui/SignInPrompt.svelte';

	let account = $state.raw(auth.getAuth());
	onMount(() => auth.subscribe(() => { account = auth.getAuth(); }));
</script>

<PageTitle name="notifications" />

<section class="page-content">
	<h1>notifications</h1>
	{#if !account.ready}
		<Loading label="loading account" inline />
	{:else if account.did && account.notifications}
		{#key account.agent}<NotificationList />{/key}
	{:else}
		<SignInPrompt to={account.did ? 'this account again to see your notifications' : 'see your notifications'} />
	{/if}
</section>

<style>
	section { max-width: 46rem; }
	h1 { margin-bottom: 1rem; }
</style>
