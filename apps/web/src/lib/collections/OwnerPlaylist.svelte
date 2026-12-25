<script lang="ts">
	import { onMount, untrack } from 'svelte';
	import type { ListDetail as Detail } from '@plyr/next-core/api';
	import { sayFailure } from '@plyr/next-core/plain-error';
	import { auth } from '$lib/auth';
	import ListDetail from '$lib/ListDetail.svelte';
	import Loading from '$lib/ui/Loading.svelte';
	import LoadFailed from '$lib/ui/LoadFailed.svelte';
	import { onlyYouDetail } from './only-you';

	// an only-you playlist, read from the owner's own space by their own client
	// asked: a new one each time the page is asked to read again
	let { account, rkey, asked }: { account: ReturnType<typeof auth.getAuth>; rkey: string; asked: unknown } = $props();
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
		return () => { live = false; };
	});
	$effect(() => { void asked; untrack(() => { void load(); }); });
</script>

{#if loading}
	<Loading label="loading playlist" page />
{:else if list}
	<ListDetail {list} onlyYou reload={load} />
{:else}
	<div class="page-content">
		<h1>{problem ? 'couldn’t load this playlist' : 'playlist not found'}</h1>
		{#if problem}<LoadFailed message={problem} retry={() => { loading = true; void load(); }} />
		{:else}<a href="/library">back to your library</a>{/if}
	</div>
{/if}
