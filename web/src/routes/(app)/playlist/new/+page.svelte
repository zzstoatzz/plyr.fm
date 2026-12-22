<script lang="ts">
  import { onMount } from 'svelte';
  import { page } from '$app/state';
  import type { Track } from '@plyr/next-core/api';
  import { trackArtwork } from '@plyr/next-core/artwork';
  import { tracksContext } from '@plyr/next-core/play-context';
  import { catalogRuntime } from '@plyr/next-core/catalog/runtime';
  import { api } from '$lib/api';
  import { player } from '$lib/player.svelte';
  import { artistName, trackHref } from '$lib/tracks';
  import TrackRow from '$lib/TrackRow.svelte';
  import Artwork from '$lib/ui/Artwork.svelte';
  import Icon from '$lib/ui/Icon.svelte';
  import ImmersiveWash from '$lib/ui/ImmersiveWash.svelte';
  import PlayButton from '$lib/ui/PlayButton.svelte';
  import { picksFor, type MockData } from '$lib/collections/picks';

  let data = $state.raw<MockData>();
  let name = $state(page.url.searchParams.get('name') ?? '');
  let seeds = $state<string[]>(page.url.searchParams.getAll('t'));
  const region = undefined;
  let focus = $state<string>();
  let known = $state.raw(new Map<string, Track>());
  onMount(async () => { data = await (await fetch('/mock/data.json')).json(); });
  const picks = $derived(data ? picksFor(data, seeds, name, region, 6) : []);
  $effect(() => {
    const missing = [...seeds, ...picks.map(p => p.id)].filter(id => !known.has(id));
    if (!missing.length) return;
    void api.resolveTracks(missing).then(found => { known = new Map([...known, ...found.data.map(t => [t.id, t] as const)]); });
  });
  const tracks = $derived(seeds.flatMap(id => known.get(id) ?? []));
  const covers = $derived([...new Set(tracks.flatMap(t => trackArtwork(t) ?? []))].slice(0, 4));
  const seconds = $derived(tracks.reduce((sum, t) => sum + (t.metadata.duration_seconds ?? 0), 0));
  const heading = $derived(seeds.length ? 'goes with these' : 'start with one of these');
</script>

<article class="page-content immersive building" class:empty={!seeds.length}>
  {#if covers[0]}<ImmersiveWash src={covers[0]} />{/if}
  <header>
    <div class="cover" class:collage={covers.length === 4} class:blank={!covers.length}>
      {#if covers.length === 4}{#each covers as c (c)}<Artwork src={c} eager />{/each}{:else if covers[0]}<Artwork src={covers[0]} eager />{:else}<Icon name="music" size={30} />{/if}
    </div>
    <div class="copy">
      <input class="title" bind:value={name} placeholder="name your playlist" aria-label="playlist name" maxlength="64" />
      <div class="meta">
        <button type="button" class="hero-chip who"><Icon name="globe" size={14} /> everyone <Icon name="down" size={13} /></button>
        {#if tracks.length}<span class="hero-chip"><b>{tracks.length}</b> {tracks.length === 1 ? 'track' : 'tracks'}</span><span class="hero-chip long"><b>{catalogRuntime(seconds)}</b></span>{/if}
      </div>
    </div>
      {#if tracks.length}
        <div class="actions">
          <PlayButton class="hero-pill primary" text name={name} context={tracksContext(tracks)} start={() => player.play(tracks[0], tracks, name)} />
          <button type="button" class="hero-round" aria-label="Shuffle"><Icon name="shuffle" /></button>
          <button type="button" class="hero-round" aria-label="Share"><Icon name="share" /></button>
          <button type="button" class="hero-round" aria-label="More"><Icon name="more" /></button>
        </div>
      {/if}
  </header>

  <div class="body">
    {#if tracks.length}
      <section class="members one-line-rows">{#each tracks as track (track.id)}<TrackRow {track} collection={tracks} label={name} />{/each}</section>
    {/if}
    <label class="find"><Icon name="search" size={18} /><input placeholder={tracks.length ? 'add a track' : 'find a track'} aria-label="find a track to add" /></label>
    {#if data}
      <section class="with">
        <div class="picks">
          <div class="head"><h2>{heading}</h2><a class="atlas" href={'/atlas?to=' + encodeURIComponent(name || 'new playlist')}><Icon name="ph_atlas" size={16} /> atlas <Icon name="chevron" size={13} /></a></div>
          <ul>
            {#each picks as pick (pick.id)}
              {@const track = known.get(pick.id)}
              {#if track}
                <li class:on={focus === pick.id}>
                  <button type="button" class="art" aria-label={`Play ${track.metadata.title}`} onclick={() => { focus = pick.id; }}><Artwork src={trackArtwork(track)} /></button>
                  <div class="text">
                    <a class="truncate t" href={trackHref(track)}>{track.metadata.title}</a>
                    <span class="truncate a">{artistName(track)}</span>
                    <span class="why">{#if pick.face}<span class="face"><Artwork src={pick.face} fallbackIcon="user" /></span>{:else if pick.kind === 'likes'}<Icon name="heart_f" size={11} />{:else if pick.kind === 'sound' && seeds.length}<Icon name="wave" size={13} />{/if}<span class="truncate">{pick.reason}</span></span>
                  </div>
                  <button type="button" class="plus" aria-label={`Add ${track.metadata.title}`} onclick={() => { seeds = [...seeds, pick.id]; }}><Icon name="plus" size={18} /></button>
                </li>
              {/if}
            {/each}
          </ul>
        </div>
      </section>
    {/if}
  </div>
</article>

<style>
  article { position: relative; isolation: isolate; max-width: none; }
  header { display: flex; flex-wrap: wrap; align-items: center; gap: 1rem; padding-block: 0.75rem 1rem; }
  .cover { width: 8rem; aspect-ratio: 1; flex: none; border-radius: 0.75rem; overflow: hidden; box-shadow: 0 1rem 2.2rem rgb(0 0 0 / 0.28); }
  .blank { display: grid; place-items: center; box-shadow: none; border: 1.5px dashed var(--line); color: var(--faint); width: 5.5rem; }
  .collage { display: grid; grid-template-columns: 1fr 1fr; }
  .collage :global(.artwork) { border-radius: 0; }
  .copy { flex: 1; min-width: 0; grid-template-columns: minmax(0, 1fr); display: grid; gap: 0.7rem; justify-items: start; }
  .title { width: 100%; border: 0; border-bottom: 1.5px solid transparent; background: none; color: var(--text); font: inherit; font-size: 1.65rem; font-weight: 750; letter-spacing: -0.02em; padding: 0.1rem 0; outline: 0; }
  .title::placeholder { color: var(--faint); }
  .title:focus, .empty .title { border-color: var(--accent); }
  .meta { display: flex; flex-wrap: wrap; gap: 0.45rem; }
  .who { display: inline-flex; align-items: center; gap: 0.35rem; border: 0; }
  .actions { display: flex; gap: 0.6rem; width: 100%; }
  .actions :global(.primary) { flex: 1; }
  /* mock only: the fake sign-in can't read likes */
  .members :global(p.state) { display: none; }
  @media (max-width: 720px) { .long { display: none; } }
  .actions :global(.primary) { min-width: 6.5rem; }
  .find { display: flex; align-items: center; gap: 0.7rem; height: 3rem; margin-block: 0.9rem 1.1rem; padding-inline: 1rem; border-radius: 999px; background: var(--raised); color: var(--faint); }
  .find input { flex: 1; min-width: 0; border: 0; background: none; color: var(--text); font: inherit; font-size: 1rem; outline: 0; }
  .find input::placeholder { color: var(--muted); }
  .head { display: flex; align-items: center; justify-content: space-between; margin: 0.4rem 0 0.35rem; }
  h2 { font-size: 1.1rem; margin: 0; }
  .atlas { display: inline-flex; align-items: center; gap: 0.35rem; min-height: 2.75rem; color: var(--muted); font-size: var(--t-14); font-weight: 650; }
  ul { list-style: none; margin: 0; padding: 0; }
  li { display: grid; grid-template-columns: 3.25rem minmax(0, 1fr) 2.75rem; gap: 0.75rem; align-items: center; min-height: 4.65rem; margin-inline: -0.5rem; padding-inline: 0.5rem; border-radius: 0.6rem; }
  li.on { background: var(--hover); }
  .art { padding: 0; border: 0; background: none; border-radius: 0.42rem; overflow: hidden; }
  .text { min-width: 0; display: grid; }
  .t { font-weight: 650; }
  .a { color: var(--muted); font-size: var(--t-14); }
  .why { display: flex; align-items: center; gap: 0.35rem; min-width: 0; color: var(--faint); font-size: var(--t-12-8); }
  .why :global(svg) { flex: none; }
  .face { flex: none; width: 1rem; height: 1rem; border-radius: 50%; overflow: hidden; }
  .plus { width: 2.75rem; height: 2.75rem; border: 1.5px solid var(--line); border-radius: 50%; background: none; color: var(--text); display: grid; place-items: center; }
  @media (min-width: 1100px) {
    article { display: grid; grid-template-columns: clamp(19rem, 24%, 24rem) minmax(0, 1fr); column-gap: 3rem; align-items: start; }
    header { flex-direction: column; align-items: start; gap: 1.5rem; padding-block: 1rem 0; }
    .cover { width: 100%; max-width: 16rem; }
    .copy { width: 100%; flex: none; }
    .title { font-size: 2.2rem; }
    .body { padding-top: 1rem; }
    .picks ul { display: grid; grid-template-columns: 1fr 1fr; column-gap: 2.5rem; }
  }
</style>
