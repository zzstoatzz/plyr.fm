<script lang="ts">
	import { onMount } from 'svelte';
	import { auth } from '$lib/auth';
	import OwnerTrack from '$lib/catalog/OwnerTrack.svelte';
	import TrackDetail from '$lib/catalog/TrackDetail.svelte';
	import Loading from '$lib/ui/Loading.svelte';
	import BlockedNotice from '$lib/moderation/BlockedNotice.svelte';
	import { blocks } from '$lib/blocks.svelte';
	import type { PageProps } from './$types';

	let { data }: PageProps = $props();
	let account = $state.raw(auth.getAuth());
	onMount(() => auth.subscribe(() => { account = auth.getAuth(); }));
</script>

{#if data.track && blocks.has(data.track.artist.did)}
	<div class="page-content"><BlockedNotice did={data.track.artist.did} name={data.track.artist.profile.display_name || data.track.artist.profile.handle} /></div>
{:else if data.track}
	<TrackDetail track={data.track} />
{:else if !account.ready}
	<Loading label="loading track" page />
{:else if account.did === data.address.owner && account.rpc}
	{#key account.rpc}
		{#key data.address.rkey}<OwnerTrack {account} rkey={data.address.rkey} />{/key}
	{/key}
{:else}
	<div class="page-content"><h1>track not found</h1><a href="/">browse tracks</a></div>
{/if}
