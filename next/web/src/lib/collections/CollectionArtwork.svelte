<script lang="ts">
  import type { ListSummary } from '@plyr/next-core/api';
  import { collectionArtwork, coverUrl } from '@plyr/next-core/artwork';
  import Artwork from '$lib/ui/Artwork.svelte';

  let { list, eager = false }: { list: ListSummary; eager?: boolean } = $props();
  const fallback = $derived(collectionArtwork(list));
  const owned = $derived(list.metadata.cover_blob_cid ? coverUrl(list.owner.did, list.metadata.cover_blob_cid) : undefined);
</script>

<Artwork src={owned ?? fallback} fallback={fallback === owned ? undefined : fallback} {eager} />
