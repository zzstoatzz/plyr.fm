<script lang="ts">
	import ArtistView from '$lib/catalog/ArtistView.svelte';
	import type { PageProps } from './$types';
	import PageTitle from '$lib/ui/PageTitle.svelte';

	let { data }: PageProps = $props();
</script>

<PageTitle name={data.artist.display_name?.trim() || data.artist.handle || data.artist.did} />

{#key data.artist.did}
	<ArtistView artist={data.artist} metrics={data.metrics} />
{/key}
