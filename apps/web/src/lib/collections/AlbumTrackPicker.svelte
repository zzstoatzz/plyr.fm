<script lang="ts">
  import { onMount } from 'svelte';
  import type { Track } from '@plyr/next-core/api';
  import { facets, filterTracks, loadAll } from '@plyr/next-core/catalog/owned';
  import { isPrivateTrack } from '@plyr/next-core/track-access';
  import { api } from '$lib/api';
  import LoadFailed from '$lib/ui/LoadFailed.svelte';
  import Icon from '$lib/ui/Icon.svelte';
  import Loading from '$lib/ui/Loading.svelte';
  import PickRow from './PickRow.svelte';

  // your tracks by search or tag, never one long list to scroll
  let { did, selected, add, disabled }: { did: string; selected: Set<string>; add: (track: Track) => void; disabled: boolean } = $props();
  let all = $state.raw<Track[]>();
  let failed = $state(false);
  let query = $state('');
  let tag = $state<string>();
  const noLabel = () => '';
  const tags = $derived(all ? facets(all, noLabel).tags.slice(0, 8) : []);
  const searching = $derived(!!query.trim() || !!tag);
  const found = $derived(all && searching ? filterTracks(all, { query, sort: 'recent', tag }, noLabel).slice(0, 30) : []);

  let live = true;
  function load() {
    failed = false;
    loadAll(cursor => api.tracks({ artist_did: did, limit: 100, cursor }))
      .then(tracks => { if (live) all = tracks.filter(track => track.artist.did === did && !isPrivateTrack(track)); }, () => { if (live) failed = true; });
  }
  onMount(() => { load(); return () => { live = false; }; });
</script>

<section aria-label="add your tracks">
  <label class="find">
    <Icon name="search" size={18} />
    <input type="search" bind:value={query} placeholder="add a track you've posted" aria-label="find your tracks" autocomplete="off" {disabled} />
    {#if query}<button type="button" class="icon-button" aria-label="clear" onclick={() => { query = ''; }}><Icon name="remove" size={16} /></button>{/if}
  </label>
  {#if tags.length}
    <div class="chips">
      {#each tags as item (item.name)}
        <button type="button" class="chip" aria-pressed={tag === item.name} onclick={() => { tag = tag === item.name ? undefined : item.name; }}>{item.name} <small>{item.count}</small></button>
      {/each}
    </div>
  {/if}
  {#if failed}<LoadFailed what="your tracks" retry={load} />
  {:else if !all}<Loading label="loading your tracks" inline />
  {:else if searching}
    {#if found.length}
      <ul>{#each found as track (track.record.uri)}<PickRow {track} place="album" added={selected.has(track.record.uri)} {disabled} add={() => add(track)} />{/each}</ul>
    {:else}<p class="state">nothing matches.</p>{/if}
  {/if}
</section>

<style>
  .find { display: flex; align-items: center; gap: 0.7rem; height: 3rem; margin-block: 0.9rem 0.8rem; padding-inline: 1rem; border-radius: 999px; background: var(--raised); color: var(--faint); }
  .find:focus-within { outline: 2px solid var(--accent); }
  input { flex: 1; width: 100%; min-width: 0; border: 0; outline: 0; background: none; color: var(--text); font: inherit; font-size: var(--t-16); }
  input::placeholder { color: var(--muted); }
  input::-webkit-search-cancel-button { display: none; }
  .chips { display: flex; flex-wrap: wrap; gap: 0.4rem; margin-block: 0.6rem; }
  .chip { min-height: 2rem; padding: 0 0.75rem; border-radius: 999px; border: 1px solid var(--line); background: transparent; color: var(--text); }
  .chip[aria-pressed='true'] { background: var(--text); color: var(--bg); border-color: var(--text); }
  .chip small { opacity: 0.7; }
  ul { list-style: none; padding: 0; margin: 0.5rem 0 0; }
</style>
