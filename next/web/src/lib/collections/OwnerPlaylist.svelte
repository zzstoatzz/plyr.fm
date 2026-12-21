<script lang="ts">
	import { onMount } from 'svelte';
	import type { ListDetail as Detail } from '@plyr/next-core/api';
	import { sayFailure } from '@plyr/next-core/plain-error';
	import { auth } from '$lib/auth';
	import ListDetail from '$lib/ListDetail.svelte';
	import Loading from '$lib/ui/Loading.svelte';
	import { onlyYouDetail } from './only-you';

	// an only-you playlist, read from the owner's own space by their own client
	let { account, rkey }: { account: ReturnType<typeof auth.getAuth>; rkey: string } = $props();
	let list = $state.raw<Detail>();
	let loading = $state(true);
	let problem = $state('');
	let live = false;
	const current = () => live && auth.getAuth().rpc === account.rpc;

	async function load() {
		problem = '';
		try {
			const found = await onlyYouDetail(account, rkey);
			if (current()) list = found;
		} catch (failure) {
			if (current()) problem = sayFailure(failure, 'could not load this playlist.');
		} finally {
			if (current()) loading = false;
		}
	}
	onMount(() => {
		live = true;
		void load();
		return () => { live = false; };
	});
</script>

{#if loading}
	<Loading label="loading playlist" page />
{:else if list}
	<ListDetail {list} onlyYou reload={load} />
{:else}
	<div class="page-content">
		<h1>{problem ? 'couldn’t load this playlist' : 'playlist not found'}</h1>
		{#if problem}<p class="state" role="alert">{problem}</p><button type="button" class="text-button" onclick={() => { loading = true; void load(); }}>try again</button>
		{:else}<a href="/library">back to your library</a>{/if}
	</div>
{/if}
