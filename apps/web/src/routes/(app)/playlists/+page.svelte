<script lang="ts">
  import type { ListSummary } from '@plyr/next-core/api';
  import { findPlaylists, withTracks } from '@plyr/next-core/collections/everyones-playlists';
  import { api } from '$lib/api';
  import PagedListing from '$lib/catalog/PagedListing.svelte';
  import PlaylistShelf from '$lib/collections/PlaylistShelf.svelte';
  import Icon from '$lib/ui/Icon.svelte';
  import PageTitle from '$lib/ui/PageTitle.svelte';

  let query = $state('');
  let field: HTMLInputElement;
  let found = $state<{ q: string; hits: ListSummary[] } | null>(null);
  $effect(() => {
    const q = query.trim();
    if (!q) { found = null; return; }
    const request = new AbortController();
    const wait = setTimeout(() => findPlaylists(api, q, request.signal).then(hits => { if (!request.signal.aborted) found = { q, hits }; }, () => undefined), 200);
    return () => { clearTimeout(wait); request.abort(); };
  });
</script>

<PageTitle name="playlists" />
<section class="page-content everyone">
  <h1>playlists</h1>
  <p class="lede">made by people on plyr.fm, newest first</p>
  <label class="search">
    <Icon name="search" size={18} />
    <input bind:this={field} type="search" placeholder="find a playlist" aria-label="find a playlist" bind:value={query} autocomplete="off" />
    {#if query}<button class="clear" type="button" aria-label="clear search" onclick={() => { query = ''; field.focus(); }}><Icon name="remove" size={16} /></button>{/if}
  </label>
  {#if query.trim()}
    {#if found && !found.hits.length}<p class="state">no playlists match “{found.q}”.</p>{/if}
    {#if found}<PlaylistShelf lists={found.hits} owners />{/if}
  {:else}
    <PagedListing load={cursor => api.playlists({ cursor, limit: 30 })} label="playlists" empty="no playlists yet." key="playlists">
      {#snippet items(lists: ListSummary[])}<PlaylistShelf lists={withTracks(lists)} owners />{/snippet}
    </PagedListing>
  {/if}
</section>

<style>
  .everyone { max-width: 118rem; margin-inline: 0; }
  .lede { margin: 0.2rem 0 1rem; color: var(--faint); }
  .search { display: flex; align-items: center; gap: 0.6rem; max-width: 30rem; min-height: 2.9rem; margin-bottom: 1.4rem; padding: 0 0.6rem 0 0.85rem; border: 1px solid var(--line); border-radius: 0.75rem; background: var(--surface); color: var(--muted); }
  .search:focus-within { border-color: var(--accent); box-shadow: 0 0 0 3px color-mix(in srgb, var(--accent) 22%, transparent); }
  .search input { flex: 1; min-width: 0; border: 0; background: none; color: var(--text); font-size: max(16px, 1rem); outline: none; padding: 0.5rem 0; }
  .search input::-webkit-search-cancel-button { display: none; }
  .clear { display: grid; place-items: center; width: 2.25rem; height: 2.25rem; border: 0; border-radius: 50%; background: none; color: var(--muted); }
  .state { color: var(--faint); }
</style>
