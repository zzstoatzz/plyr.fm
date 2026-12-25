<script lang="ts">
	import { onMount } from 'svelte';
	import ListDetail from '$lib/ListDetail.svelte';
	import OwnerPlaylist from '$lib/collections/OwnerPlaylist.svelte';
	import { auth } from '$lib/auth';
	import Loading from '$lib/ui/Loading.svelte';
	import type { PageProps } from './$types';
	let { data }: PageProps = $props();
	let account = $state.raw(auth.getAuth());
	onMount(() => auth.subscribe(() => { account = auth.getAuth(); }));
</script>

{#if data.list}
	{#key data.list.record.uri}<ListDetail list={data.list} />{/key}
{:else if !account.ready}
	<Loading label="loading playlist" page />
{:else if account.did === data.address.owner && account.rpc}
	{#key account.rpc}
		{#key data.address.rkey}<OwnerPlaylist {account} rkey={data.address.rkey} asked={data.address} />{/key}
	{/key}
{:else}
	<div class="page-content"><h1>playlist not found</h1><a href="/">browse tracks</a></div>
{/if}
