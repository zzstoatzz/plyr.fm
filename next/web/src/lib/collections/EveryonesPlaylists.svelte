<script lang="ts">
  import type { ListSummary } from '@plyr/next-core/api';
  import { everyonesPreview } from '@plyr/next-core/collections/everyones-playlists';
  import { api } from '$lib/api';
  import Artwork from '$lib/ui/Artwork.svelte';
  import Icon from '$lib/ui/Icon.svelte';

  /** the way to everyone's playlists, as a tile beside liked tracks and your uploads: the newest covers, the newest names. */
  let lists = $state<ListSummary[] | undefined>();
  let failed = $state(false);
  $effect(() => {
    let live = true;
    api.playlists({ limit: 16 }).then(page => { if (live) lists = page.data; }, () => { if (live) failed = true; });
    return () => { live = false; };
  });
  const preview = $derived(everyonesPreview(lists ?? [], 10));
  const covers = $derived(preview.covers.slice(0, 4));
  // the next few covers, drawn along the tile when it has a whole row to itself
  const more = $derived(preview.covers.slice(4));
  const summary = $derived(failed || (lists && !preview.newest.length) ? 'made by people on plyr.fm' : !lists ? 'loading…' : `new: ${preview.newest.join(', ')}`);
</script>

<a class="collection" href="/playlists">
  <span class="cover" class:mosaic={covers.length === 4}>
    {#if covers.length === 4}{#each covers as src (src)}<Artwork {src} />{/each}{:else if covers[0]}<Artwork src={covers[0]} />{/if}
  </span>
  <span class="text"><strong>everyone's playlists</strong><span class="subtle">{summary}</span></span>
  {#if more.length}<span class="strip" aria-hidden="true">{#each more as src (src)}<span><Artwork {src} /></span>{/each}</span>{/if}
  <span class="go" aria-hidden="true"><Icon name="chevron" /></span>
</a>

<style>
  /* the last pinned tile: alone on a row, so it takes the row */
  .collection:last-child:nth-child(odd) { grid-column: 1 / -1; }
  .collection { display: grid; grid-template-columns: 6.5rem minmax(0, 1fr) auto auto; align-items: center; gap: 1.1rem; padding: 0.9rem 1.1rem 0.9rem 0.9rem; background: var(--surface); border: 1px solid var(--line); border-radius: 1rem; color: inherit; }
  @media (hover: hover) { .collection:hover { background: var(--hover); } }
  .collection:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }
  .cover { display: grid; width: 100%; aspect-ratio: 1; border-radius: 0.6rem; overflow: hidden; background: var(--raised); }
  .cover.mosaic { grid-template-columns: 1fr 1fr; }
  .cover :global(.artwork) { border-radius: 0; }
  .text { display: grid; gap: 0.15rem; min-width: 0; }
  strong { font-size: 1.35rem; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .subtle { color: var(--faint); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  .strip { display: none; gap: 0.5rem; }
  .strip > span { width: 4.5rem; aspect-ratio: 1; border-radius: 0.5rem; overflow: hidden; }
  .collection:last-child:nth-child(odd) .strip { display: flex; }
  @media (max-width: 1100px) { .collection:last-child:nth-child(odd) .strip { display: none; } }
  .go { display: grid; place-items: center; width: 2.75rem; height: 2.75rem; border-radius: 999px; background: var(--raised); color: var(--text); }
  @media (max-width: 720px) {
    .collection { grid-template-columns: 4.5rem minmax(0, 1fr) auto auto; gap: 0.8rem; padding: 0.7rem; }
    strong { font-size: var(--t-17-6); }
  }
</style>
