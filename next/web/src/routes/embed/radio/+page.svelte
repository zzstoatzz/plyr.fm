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
  <a class="brand" href={stationHref} target="_blank" rel="noopener"><Icon name="radio" size={14} />plyr.fm radio</a>
  <div class="dial" role="tablist" aria-label="Radio stations" bind:this={dial}>
    {#each radioStations as item (item.slug)}
      <button type="button" role="tab" class="stop" class:on={item === station} data-station={item.slug} aria-selected={item === station} aria-controls="radio-now"
        tabindex={item === station ? 0 : -1} onclick={() => select(item)} onkeydown={dialKey}>
        <span class="tick" aria-hidden="true"></span>{item.label}
      </button>
    {/each}
  </div>
  <div class="now" id="radio-now" role="tabpanel">
    <span class="cover"><Artwork src={song?.artwork ?? undefined} eager /></span>
    <div class="meta">
      <span class="label" class:listening={playing}><span class="dot"></span>{song?.live ? 'live' : playing ? 'listening now' : 'on air'}<span class="pinned"> · {station.label}</span></span>
      {#if song}
        <a class="title truncate" href={song.live ? stationHref : trackHref(song.track)} target="_blank" rel="noopener">{song.title}</a>
        {#if artistHref}<a class="artist truncate" href={artistHref} target="_blank" rel="noopener">{song.artist}</a>
        {:else}<span class="artist truncate">{song.artist}</span>{/if}
      {:else}
        <strong class="title truncate">{station.label} radio</strong>
        <span class="artist truncate">{feedState?.error ? 'off air for a moment' : 'tuning in…'}</span>
      {/if}
      {#if player.error && playing}<span class="artist truncate">{player.error}</span>{/if}
      {#if playing && song && !song.live}<LiveProgress />{/if}
    </div>
    {#if song}
      <button class="play" type="button" aria-label={playing ? 'Pause' : 'Listen live'} onclick={toggle}><Icon name={playing ? 'pause' : 'play'} size={20} /></button>
    {/if}
  </div>
</div>

<style>
  .radio-embed { height: 100dvh; box-sizing: border-box; display: flex; flex-direction: column; gap: 0.7rem; padding: 0.75rem 0.85rem 0.85rem; background: var(--bg); color: var(--text); overflow: hidden; }
  a { color: inherit; text-decoration: none; }
  a:is(:hover, :focus-visible) { text-decoration: underline; }
  .brand { display: inline-flex; align-items: center; gap: 0.35rem; align-self: start; font-size: var(--t-12-8); font-weight: 700; color: var(--muted); }

  .dial { position: relative; display: flex; justify-content: space-between; padding-top: 0.4rem; }
  .dial::before { content: ''; position: absolute; top: 0.55rem; inset-inline: 0.5rem; height: 2px; border-radius: 2px; background: var(--line); }
  .stop { position: relative; display: flex; flex-direction: column; align-items: center; gap: 0.3rem; padding: 0 0.2rem; font: inherit; font-size: var(--t-12-8); color: var(--faint); background: none; border: 0; white-space: nowrap; cursor: pointer; }
  .stop:is(:hover, :focus-visible) { color: var(--muted); }
  .tick { width: 2px; height: 0.5rem; border-radius: 2px; background: var(--line); transition: height var(--spring-snap-ms) var(--spring-snap), margin var(--spring-snap-ms) var(--spring-snap), background var(--fade-quick); }
  .stop.on { color: var(--accent); font-weight: 700; }
  .stop.on .tick { height: 1.15rem; margin-block: -0.32rem -0.33rem; background: var(--accent); box-shadow: 0 0 7px 1px color-mix(in srgb, var(--accent) 65%, transparent); }

  .now { flex: 1; min-height: 0; display: flex; align-items: center; gap: 0.75rem; }
  .cover { flex: none; width: min(5.25rem, 24vw); border-radius: 0.5rem; overflow: hidden; }
  .meta { flex: 1; min-width: 0; display: grid; gap: 0.12rem; }
  .label { display: inline-flex; align-items: center; gap: 0.3rem; font-size: var(--t-12); color: var(--faint); }
  .dot { width: 0.4rem; height: 0.4rem; border-radius: 50%; background: currentColor; }
  .label.listening { color: var(--accent); }
  .pinned { display: none; }
  .title { font-weight: 700; font-size: var(--t-16-8); }
  .artist { font-size: var(--t-13-6); color: var(--muted); }
  .meta :global(progress) { height: 0.3rem; margin-top: 0.3rem; }
  .play { flex: none; display: grid; place-items: center; width: 2.75rem; height: 2.75rem; border-radius: 50%; border: 0; background: var(--text); color: var(--bg); cursor: pointer; }

  /* short frames keep the pinned station without the dial */
  @media (max-height: 183px) {
    .dial { display: none; }
    .pinned { display: inline; }
    .cover { width: min(3.5rem, 20vw, calc(100dvh - 2.5rem)); }
  }
  @media (max-height: 99px) {
    .brand { display: none; }
  }
  /* tall portrait frames grow the art above the song */
  @media (min-height: 300px) and (max-aspect-ratio: 6/5) {
    .now { flex-wrap: wrap; align-content: center; justify-content: center; }
    .cover { width: min(100%, calc(100dvh - 13rem)); }
    .meta { flex-basis: calc(100% - 3.5rem); }
  }
  @media (max-width: 279px) { .cover { display: none; } }
</style>
