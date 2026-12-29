<script lang="ts">
  import { onMount } from 'svelte';
  import { page } from '$app/state';
  import type { Track } from '@plyr/next-core/api';
  import { showsPause, tracksContext } from '@plyr/next-core/play-context';
  import { player } from '$lib/player.svelte';
  import { contextState, pressContext } from '$lib/play-control.svelte';
  import Scrub from '$lib/Scrub.svelte';
  import { artistName, clock, trackHref } from '$lib/tracks';
  import Artwork from '$lib/ui/Artwork.svelte';
  import Icon from '$lib/ui/Icon.svelte';
  import PlayButton from '$lib/ui/PlayButton.svelte';
  import ClosedLine from './ClosedLine.svelte';
  import PlayingWave from '$lib/ui/PlayingWave.svelte';

  import { canEmbed, closedEmbed, embedArtwork, type catalogEmbed } from './catalog';

  let { data }: { data: Awaited<ReturnType<typeof catalogEmbed>> } = $props();
  const playable = $derived(data.tracks.filter(canEmbed));
  const cover = $derived(!data.tracks[0] || canEmbed(data.tracks[0]) || closedEmbed(data.tracks[0]) ? data.artwork ?? undefined : undefined);
  // nothing here plays for everyone: the bar says why and shows the way in
  const closed = $derived(playable.length ? undefined : data.tracks.find(closedEmbed));
  const context = $derived(tracksContext(playable));
  const started = $derived(contextState(context) !== 'idle');
  // what the bar shows: the track that is on, or the one its play button starts with
  const shown = $derived(started && player.current ? player.current : playable[0]);

  // one artist's own tracks say how long each is, not the same name on every row
  const solo = $derived(data.kind !== 'playlist' && data.tracks.every(track => track.artist.did === data.tracks[0].artist.did));
  const byline = (track: Track) => !canEmbed(track) && !closedEmbed(track) ? 'playback unavailable'
    : solo && track.metadata.duration_seconds ? clock(track.metadata.duration_seconds) : artistName(track);

  const start = (track: Track) => player.play(track, playable, data.title);

  onMount(() => {
    const [first] = playable;
    if (page.url.searchParams.get('autoplay') !== '1' || !first) return;
    const task = requestAnimationFrame(() => start(first));
    return () => cancelAnimationFrame(task);
  });
</script>

<section class="catalog-embed" class:person={data.kind === 'artist'} data-testid="catalog-embed">
  <div class="picture"><Artwork src={cover} eager /></div>
  <header>
    {#if data.kind === 'artist'}<span class="face"><Artwork src={cover} eager /></span>{/if}
    <div class="heading">
      <h1 class="truncate"><a href={data.href} target="_blank" rel="noopener">{data.title}</a></h1>
      {#if data.subtitle}<span class="owner subtle truncate">{data.subtitle}</span>{/if}
    </div>
    <a class="brand" href={data.href} target="_blank" rel="noopener">plyr.fm</a>
  </header>
  <div class="list">
    {#each data.tracks as track}
      {@const row = tracksContext([track])}
      {@const playState = contextState(row)}
      <button class="row" class:on={playState !== 'idle'} type="button" data-play-state={playState} disabled={!canEmbed(track)}
        aria-label={`${showsPause(playState) ? 'Pause' : 'Play'} ${track.metadata.title}`} onclick={() => pressContext(row, () => start(track))}>
        <span class="thumb"><Artwork src={embedArtwork(track)} /></span>
        <span class="name">
          <span class="truncate">{track.metadata.title}</span>
          <span class="by truncate">{byline(track)}</span>
        </span>
        {#if canEmbed(track)}<span class="state">{#if playState === 'playing'}<PlayingWave />{:else}<Icon name={showsPause(playState) ? 'pause' : 'play'} size={16} />{/if}</span>
        {:else if closedEmbed(track)}<span class="state"><Icon name="lock" size={14} /></span>{/if}
      </button>
    {:else}<p class="empty subtle">no tracks available.</p>{/each}
  </div>
  {#if shown}
    <div class="bar" data-testid="embed-bar">
      <Scrub clockLabels={false} />
      <div class="now">
        <span class="thumb"><Artwork src={embedArtwork(shown)} eager /></span>
        <div class="name">
          <a class="truncate" href={trackHref(shown)} target="_blank" rel="noopener">{shown.metadata.title}</a>
          {#if player.error}<span class="by truncate" role="status">{player.error}</span>
          {:else}<span class="by truncate"><span class="time">{clock(started ? player.position : 0)} / {clock(started ? player.duration : shown.metadata.duration_seconds)}</span> · {artistName(shown)}</span>{/if}
        </div>
        <button class="icon-button" type="button" aria-label="Previous track" disabled={!started} onclick={() => player.previous()}><Icon name="previous" size={18} /></button>
        <PlayButton {context} name={data.title} size={20} start={() => start(shown)} />
        <button class="icon-button" type="button" aria-label="Next track" disabled={!started || player.index + 1 >= player.queue.length} onclick={() => player.next()}><Icon name="next" size={18} /></button>
      </div>
    </div>
  {:else if closed}
    <div class="bar closed" data-testid="embed-closed"><ClosedLine track={closed} href={data.href} /></div>
  {/if}
</section>

<style>
  /* the frame never scrolls, only the list does, so the play button is on screen at any height */
  .catalog-embed { display: grid; grid-template: auto minmax(0, 1fr) auto / minmax(0, 1fr); height: 100dvh; padding: 0.6rem 0.75rem; background: var(--bg); overflow: hidden; }
  .picture { display: none; }
  header { display: flex; gap: 0.6rem; align-items: baseline; padding-bottom: 0.4rem; min-width: 0; }
  .heading { display: flex; flex: 1; gap: 0.5rem; align-items: baseline; min-width: 0; }
  h1 { font-size: var(--t-16-8); }
  .owner { flex: 0 1000 auto; min-width: 3rem; }
  .owner, .brand, .by { font-size: var(--t-12-8); }
  .brand { color: var(--muted); font-weight: 700; white-space: nowrap; }

  .face { display: block; flex: none; align-self: center; width: 1.75rem; border-radius: 50%; overflow: hidden; }

  .list { min-height: 0; overflow-y: auto; border-top: 1px solid var(--line); scrollbar-width: thin; }
  .row { display: flex; gap: 0.65rem; align-items: center; width: 100%; padding: 0.3rem 0.4rem 0.3rem 0; border: 0; background: none; text-align: left; }
  .row + .row { border-top: 1px solid var(--line); }
  .row.on { color: var(--accent); }
  @media (hover: hover) { .row:not(:disabled):hover { background: var(--hover); } }
  .thumb { flex: none; width: 2.5rem; border-radius: 0.35rem; overflow: hidden; }
  .name { display: grid; flex: 1; min-width: 0; }
  .by { color: var(--muted); }
  .time { font-variant-numeric: tabular-nums; }
  .state { display: grid; flex: none; margin: 0; place-items: center; width: 1.25rem; color: var(--muted); }
  .row.on .state { color: inherit; }
  .empty { padding-block: 0.6rem; }

  /* the seek bar is the line between the list and the player */
  .bar { min-width: 0; }
  .closed { padding-top: 0.6rem; border-top: 1px solid var(--line); }
  .now { display: flex; gap: 0.15rem; align-items: center; }
  .now .name { padding-inline: 0.5rem 0.25rem; }
  .now .name a { font-weight: 700; }
  .now .icon-button { min-width: 2.25rem; }

  @media (min-width: 560px) and (min-height: 260px) {
    .catalog-embed { grid-template-columns: min(32vw, 14rem) minmax(0, 1fr); column-gap: 1rem; padding: 0.9rem; }
    .picture { display: block; grid-row: 1 / 4; align-self: center; border-radius: 0.6rem; overflow: hidden; }
  }
  @media (min-width: 560px) and (min-height: 260px) {
    .face { display: none; }
    .person .picture { border-radius: 50%; }
  }
  /* a blog post's usual height: one line a track, so a few of them show */
  @media (max-height: 259px) {
    .row { padding-block: 0.2rem; }
    .row .thumb { width: 1.75rem; }
    .row .name { display: flex; gap: 0.5rem; align-items: baseline; }
    .row .name .by { flex: 0 1000 auto; min-width: 3rem; }
  }
  /* too short for a list: just the player */
  @media (max-height: 189px) {
    .catalog-embed { grid-template-rows: auto; align-content: center; }
    header, .list { display: none; }
  }
  @media (max-width: 299px) { .now .thumb, .brand { display: none; } }
</style>
