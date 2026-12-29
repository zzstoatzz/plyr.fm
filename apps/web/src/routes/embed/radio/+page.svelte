<script lang="ts">
  import { resolve } from '$app/paths';
  import { page } from '$app/state';
  import { onMount, untrack } from 'svelte';
  import { tabForKey } from '@plyr/next-core/catalog/tabs';
  import { radioStationBySlug, radioStationPath, radioStations, type RadioStation } from '@plyr/next-core/radio';
  import type { RadioFeedState } from '@plyr/next-core/radio-feed';
  import { feeds, tuneRadio } from '$lib/radio/station';
  import LiveProgress from '$lib/radio/LiveProgress.svelte';
  import { player } from '$lib/player.svelte';
  import { showsPause, stationContext } from '@plyr/next-core/play-context';
  import { contextState, pressContext } from '$lib/play-control.svelte';
  import { trackHref } from '$lib/tracks';
  import Artwork from '$lib/ui/Artwork.svelte';
  import Icon from '$lib/ui/Icon.svelte';

  let station = $state.raw<RadioStation>(radioStationBySlug(page.url.searchParams.get('station')) ?? radioStations[0]);
  let feedState = $state.raw<RadioFeedState>();
  let active = $state(false);
  let dial: HTMLElement;
  let autoplay = page.url.searchParams.get('autoplay') === '1';
  let song = $derived(feedState?.snapshot?.currentSong);
  let playing = $derived(showsPause(contextState(stationContext(station.slug))));
  let stationHref = $derived(radioStationPath(station));
  let artistHref = $derived(song && !song.live ? resolve('/(app)/u/[actor]', { actor: song.track.artist.profile.handle || song.track.artist.did }) : undefined);

  onMount(() => {
    active = true;
    return () => { active = false; player.stopRadio(); };
  });

  $effect(() => {
    if (!active) return;
    const feed = feeds.get(station.slug);
    if (!feed) return;
    const update = () => {
      feedState = feed.getSnapshot();
      if (autoplay && feedState.snapshot?.currentSong) {
        autoplay = false;
        untrack(() => tuneRadio(station));
      }
    };
    const stop = feed.subscribe(update);
    untrack(update);
    return stop;
  });

  function toggle() {
    pressContext(stationContext(station.slug), () => tuneRadio(station));
  }

  /** A listener keeps listening across the switch; a paused embed just shows the new station. */
  function select(next: RadioStation) {
    if (next === station) return;
    const listening = playing;
    feedState = feeds.get(next.slug)?.getSnapshot();
    station = next;
    if (listening) tuneRadio(next);
    else player.stopRadio();
  }

  function dialKey(event: KeyboardEvent) {
    const next = tabForKey(radioStations, station, event.key);
    if (!next) return;
    event.preventDefault();
    select(next);
    dial.querySelector<HTMLElement>(`[data-station="${next.slug}"]`)?.focus();
  }
</script>

<svelte:head><title>{station.label} radio · plyr.fm</title></svelte:head>
<div class="radio-embed" data-testid="radio-embed">
  <span class="cover"><Artwork src={song?.artwork ?? undefined} eager /></span>
  <header>
    <h1 class="truncate"><a href={stationHref} target="_blank" rel="noopener">{station.label} radio</a></h1>
    <a class="brand" href={stationHref} target="_blank" rel="noopener">plyr.fm</a>
  </header>
  <div class="dial" role="tablist" aria-label="Radio stations" bind:this={dial}>
    {#each radioStations as item (item.slug)}
      <button type="button" role="tab" class="stop" class:on={item === station} data-station={item.slug} aria-selected={item === station} aria-controls="radio-now"
        tabindex={item === station ? 0 : -1} onclick={() => select(item)} onkeydown={dialKey}>
        <span class="tick" aria-hidden="true"></span>{item.label}
      </button>
    {/each}
  </div>
  <div class="now" id="radio-now" role="tabpanel">
    <div class="meta">
      <span class="label" class:listening={playing}><span class="dot"></span>{song?.live ? 'live' : playing ? 'listening now' : 'on air'}<span class="pinned"> · {station.label}</span></span>
      {#if song}
        <a class="title truncate" href={song.live ? stationHref : trackHref(song.track)} target="_blank" rel="noopener">{song.title}</a>
        {#if player.error && playing}<span class="artist truncate" role="status">{player.error}</span>
        {:else if artistHref}<a class="artist truncate" href={artistHref} target="_blank" rel="noopener">{song.artist}</a>
        {:else}<span class="artist truncate">{song.artist}</span>{/if}
      {:else}
        <strong class="title truncate">{station.label} radio</strong>
        <span class="artist truncate">{feedState?.error || 'tuning in…'}</span>
      {/if}
    </div>
    {#if song}
      <button class="primary-button" type="button" aria-label={playing ? 'Pause' : 'Listen live'} onclick={toggle}><Icon name={playing ? 'pause' : 'play'} size={20} /></button>
    {/if}
  </div>
  <div class="line">{#if playing && song && !song.live}<LiveProgress />{/if}</div>
</div>

<style>
  .radio-embed {
    display: grid; grid-template: 'head head' auto 'dial dial' auto 'cover now' minmax(0, 1fr) 'line line' auto / auto minmax(0, 1fr);
    column-gap: 0.75rem; height: 100dvh; padding: 0.6rem 0.75rem; background: var(--bg); overflow: hidden;
  }
  header { grid-area: head; display: flex; gap: 0.6rem; align-items: baseline; min-width: 0; }
  h1 { flex: 1; font-size: var(--t-16-8); }
  .brand { color: var(--muted); font-size: var(--t-12-8); font-weight: 700; }

  .dial { grid-area: dial; position: relative; display: flex; justify-content: space-between; padding-block: 0.7rem 0.4rem; }
  .dial::before { content: ''; position: absolute; top: 0.85rem; inset-inline: 0.5rem; height: 2px; border-radius: 2px; background: var(--line); }
  .stop { position: relative; display: flex; flex-direction: column; align-items: center; gap: 0.3rem; padding: 0 0.2rem; font-size: var(--t-12-8); color: var(--faint); background: none; border: 0; white-space: nowrap; }
  .stop:is(:hover, :focus-visible) { color: var(--muted); }
  .tick { width: 2px; height: 0.5rem; border-radius: 2px; background: var(--line); transition: height var(--spring-snap-ms) var(--spring-snap), margin var(--spring-snap-ms) var(--spring-snap), background var(--fade-quick); }
  .stop.on { color: var(--accent); font-weight: 700; }
  .stop.on .tick { height: 1.15rem; margin-block: -0.32rem -0.33rem; background: var(--accent); }

  .cover { grid-area: cover; align-self: center; width: min(5.25rem, 24vw); border-radius: 0.5rem; overflow: hidden; }
  .now { grid-area: now; display: flex; align-items: center; gap: 0.75rem; min-width: 0; }
  .meta { flex: 1; min-width: 0; display: grid; }
  .label { display: inline-flex; align-items: center; gap: 0.3rem; font-size: var(--t-12); color: var(--faint); white-space: nowrap; }
  .dot { width: 0.4rem; height: 0.4rem; border-radius: 50%; background: currentColor; }
  .label.listening { color: var(--accent); }
  .pinned { display: none; }
  .title { font-weight: 700; }
  .artist { font-size: var(--t-12-8); color: var(--muted); }
  .now .primary-button { flex: none; }
  /* kept in place while nothing plays, so pressing play moves nothing */
  .line { grid-area: line; display: flex; align-items: end; height: 0.6rem; }
  .line :global(progress) { appearance: none; height: 0.25rem; border: 0; border-radius: 999px; overflow: hidden; background: transparent; }
  .line :global(progress::-webkit-progress-bar) { background: color-mix(in srgb, var(--text) 22%, transparent); }
  .line :global(progress::-webkit-progress-value) { background: var(--accent); }
  .line :global(progress::-moz-progress-bar) { background: var(--accent); }

  /* short frames keep the pinned station without the dial */
  @media (max-height: 183px) {
    .radio-embed { grid-template: 'cover head' auto 'cover now' minmax(0, 1fr) 'cover line' auto / auto minmax(0, 1fr); }
    .dial { display: none; }
    .cover { width: min(30vw, 100dvh - 1.2rem); }
  }
  @media (max-height: 119px) {
    header { display: none; }
    .radio-embed { padding-block: 0.4rem; }
    .cover { width: min(24vw, 100dvh - 0.8rem); }
    .pinned { display: inline; }
  }
  @media (min-height: 260px) and (min-width: 480px) {
    .radio-embed { grid-template: 'cover head' auto 'cover dial' auto 'cover now' minmax(0, 1fr) 'cover line' auto / auto minmax(0, 1fr); --pic: min(40vw, 100dvh - 1.8rem, 20rem); column-gap: 1.25rem; padding: calc((100dvh - var(--pic)) / 2) 0.9rem; }
    .now { align-items: end; padding-bottom: 0.5rem; }
    .cover { width: var(--pic); border-radius: 0.6rem; }
  }
  /* upright: the art above the song */
  @media (min-height: 260px) and (max-aspect-ratio: 6/5) {
    .radio-embed { grid-template: 'head' auto 'dial' auto 'cover' minmax(0, 1fr) 'now' auto 'line' auto / minmax(0, 1fr); row-gap: 0.3rem; padding: 0.6rem 0.75rem; }
    .cover { justify-self: center; width: min(100%, 100dvh - 12rem); }
  }
  @media (max-width: 299px) and (max-height: 259px) { .cover { display: none; } }
</style>
