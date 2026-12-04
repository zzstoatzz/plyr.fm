<script lang="ts">
  import { onMount } from 'svelte';
  import { resolve } from '$app/paths';
  import { findLegacyGated, legacyGatedCopy, type LegacyGated } from '@plyr/next-core/publishing/legacy-gated';
  import { auth } from '$lib/auth';
  import { authConfig } from '$lib/auth-config';
  import { createPds } from '$lib/pds';
  import Icon from '$lib/ui/Icon.svelte';

  // On the you page: tracks gated on the old plyr.fm, which nobody can see or play here. If the read fails, the card stays away.
  let tracks = $state.raw<LegacyGated[]>([]);
  const copy = $derived(legacyGatedCopy(tracks.length));
  // a long old catalog shouldn't push the rest of the page off a phone
  const shown = $derived(tracks.slice(0, 5));
  let confirming = $state<string>();
  let deleting = $state<string>();
  let failure = $state('');

  // once you've uploaded it again, the old record is all that's left: deleting it clears it from here
  async function remove(track: LegacyGated) {
    if (deleting) return;
    deleting = track.uri; failure = '';
    try {
      await createPds(auth.getAuth()).deleteTrack(track.uri);
      tracks = tracks.filter(item => item.uri !== track.uri);
      confirming = undefined;
    } catch {
      failure = `couldn’t delete “${track.title}”. try again.`;
    } finally {
      deleting = undefined;
    }
  }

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
    <ul>
      {#each shown as track (track.uri)}
        <li>
          {#if confirming === track.uri}
            <span class="ask">delete “<span class="truncate name">{track.title}</span>” for good?</span>
            <button class="text-button" type="button" disabled={!!deleting} onclick={() => remove(track)}>{deleting === track.uri ? 'deleting…' : 'delete'}</button>
            <button class="text-button" type="button" disabled={!!deleting} onclick={() => { confirming = undefined; }}>keep it</button>
          {:else}
            <span class="truncate name">{track.title}</span>
            <button class="text-button" type="button" aria-label={`delete ${track.title}`} disabled={!!deleting} onclick={() => { confirming = track.uri; failure = ''; }}>delete</button>
          {/if}
        </li>
      {/each}
      {#if tracks.length > shown.length}<li>and {tracks.length - shown.length} more</li>{/if}
    </ul>
    {#if failure}<p class="failure" role="alert">{failure}</p>{/if}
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
  ul { list-style: none; margin: 0.6rem 0 0; padding: 0 0 0 3.35rem; display: grid; gap: 0.1rem; color: var(--muted); font-size: var(--t-14); }
  li { display: flex; align-items: center; gap: 0.5rem; min-height: 2.75rem; min-width: 0; }
  .name { min-width: 0; flex: 1; }
  .ask { flex: 1; min-width: 0; display: flex; }
  .ask .name { flex: 0 1 auto; }
  li .text-button { flex: none; color: var(--text); font-weight: 600; }
  .failure { margin: 0.4rem 0 0; color: var(--text); font-size: var(--t-13-6); }
  @media (max-width: 720px) {
    .top { flex-wrap: wrap; }
    .words { flex-basis: calc(100% - 3.5rem); }
    .go { flex-basis: 100%; justify-content: center; }
    ul { padding: 0; }
  }
</style>
