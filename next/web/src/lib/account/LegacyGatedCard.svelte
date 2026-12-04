<script lang="ts">
  import { onMount } from 'svelte';
  import { resolve } from '$app/paths';
  import { findLegacyGated, legacyGatedCopy, type LegacyGated } from '@plyr/next-core/publishing/legacy-gated';
  import { auth } from '$lib/auth';
  import { authConfig } from '$lib/auth-config';
  import Icon from '$lib/ui/Icon.svelte';

  // On the you page: tracks gated on the old plyr.fm, which nobody can see or play here. If the read fails, the card stays away.
  let tracks = $state.raw<LegacyGated[]>([]);
  const copy = $derived(legacyGatedCopy(tracks.length));
  // a long old catalog shouldn't push the rest of the page off a phone
  const shown = $derived(tracks.slice(0, 5));

  onMount(() => {
    const account = auth.getAuth();
    let live = true;
    if (account.did && account.rpc) {
      findLegacyGated(account.rpc, account.did, authConfig.NSID.track as `${string}.${string}.${string}`)
        .then(found => { if (live && auth.getAuth().rpc === account.rpc) tracks = found; }, () => {});
    }
    return () => { live = false; };
  });
</script>

{#if tracks.length}
  <section class="gated-card" aria-label="tracks that didn’t come over">
    <div class="top">
      <span class="ico" aria-hidden="true"><Icon name="lock" size={21} /></span>
      <div class="words">
        <h2>{copy.title}</h2>
        <p>{copy.detail}</p>
      </div>
      <a class="go" href={resolve('/(app)/upload')}><Icon name="upload" size={17} /><span>upload</span></a>
    </div>
    <ul>{#each shown as track (track.uri)}<li class="truncate">{track.title}</li>{/each}{#if tracks.length > shown.length}<li>and {tracks.length - shown.length} more</li>{/if}</ul>
  </section>
{/if}

<style>
  .gated-card { border: 1px solid var(--line); background: var(--surface); border-radius: 0.9rem; padding: 0.85rem 1rem; margin: 0 0 1.5rem; }
  .top { display: flex; align-items: center; gap: 0.85rem; }
  .ico { width: 2.5rem; height: 2.5rem; border-radius: 0.75rem; background: var(--hover); color: var(--muted); display: grid; place-items: center; flex: none; }
  .words { flex: 1; min-width: 0; }
  h2 { font-size: var(--t-16-8); font-weight: 700; margin: 0; }
  .words p { margin: 0.1rem 0 0; color: var(--muted); font-size: var(--t-13-6); line-height: 1.4; }
  .go { display: inline-flex; align-items: center; gap: 0.5rem; min-height: 2.6rem; padding: 0 1rem; border-radius: 0.7rem; background: var(--accent); color: var(--on-accent); font-weight: 700; white-space: nowrap; text-decoration: none; flex: none; }
  ul { list-style: none; margin: 0.6rem 0 0; padding: 0 0 0 3.35rem; display: grid; gap: 0.2rem; color: var(--muted); font-size: var(--t-14); }
  @media (max-width: 720px) {
    .top { flex-wrap: wrap; }
    .words { flex-basis: calc(100% - 3.5rem); }
    .go { flex-basis: 100%; justify-content: center; }
    ul { padding: 0; }
  }
</style>
