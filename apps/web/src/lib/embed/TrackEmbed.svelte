<script lang="ts">
  import { onMount } from 'svelte';
  import type { Track } from '@plyr/next-core/api';
  import { showsPause, tracksContext } from '@plyr/next-core/play-context';
  import { resolve } from '$app/paths';
  import { player } from '$lib/player.svelte';
  import { contextState, pressContext } from '$lib/play-control.svelte';
  import Scrub from '$lib/Scrub.svelte';
  import { artistName, clock, trackHref } from '$lib/tracks';
  import Artwork from '$lib/ui/Artwork.svelte';
  import Icon from '$lib/ui/Icon.svelte';
  import ClosedLine from './ClosedLine.svelte';
  import { canEmbed, closedEmbed, embedArtwork } from './catalog';

  let { track, autoplay }: { track: Track; autoplay: boolean } = $props();
  const context = $derived(tracksContext([track]));
  const playState = $derived(contextState(context));
  const active = $derived(playState !== 'idle');
  const allowed = $derived(canEmbed(track));
  const playing = $derived(showsPause(playState));
  const problem = $derived(active && player.error);
  const href = $derived(trackHref(track));
  const artistHref = $derived(resolve('/(app)/u/[actor]', { actor: track.artist.profile.handle || track.artist.did }));

  onMount(() => {
    if (!autoplay || !allowed) return;
    const task = requestAnimationFrame(() => player.play(track));
    return () => cancelAnimationFrame(task);
  });

  function toggle() {
    if (problem) player.play(track);
    else pressContext(context, () => player.play(track));
  }
</script>

<div class="track-embed" data-testid="track-embed">
  <a class="picture" {href} target="_blank" rel="noopener" tabindex="-1" aria-hidden="true"><Artwork src={embedArtwork(track)} eager /></a>
  <div class="words">
    <a class="title" {href} target="_blank" rel="noopener">{track.metadata.title}</a>
    <a class="artist truncate" href={artistHref} target="_blank" rel="noopener">{artistName(track)}</a>
  </div>
  <a class="brand" {href} target="_blank" rel="noopener">plyr.fm</a>
  {#if allowed}
    <div class="seek"><Scrub clockLabels={false} /></div>
    {#if problem}<span class="time truncate" role="status">{problem}</span>
    {:else}<span class="time truncate">{clock(active ? player.position : 0)} / {clock(active && player.duration ? player.duration : track.metadata.duration_seconds)}</span>{/if}
    <button type="button" class="primary-button play" aria-label={problem ? 'Retry playback' : playing ? 'Pause' : 'Play'}
      disabled={active && player.loading} onclick={toggle}><Icon name={playing ? 'pause' : 'play'} size={20} /></button>
  {:else}
    <div class="shut">{#if closedEmbed(track)}<ClosedLine {track} {href} brief />{:else}<span class="subtle">playback unavailable in this embed</span>{/if}</div>
  {/if}
</div>

<style>
  /* the playlist embed's player beside its cover; everything stays on screen at any size */
  .track-embed {
    display: grid; grid-template: 'picture words brand' minmax(0, 1fr) 'picture seek seek' auto 'picture time play' auto / auto minmax(0, 1fr) auto;
    /* the words and the player share the cover's top and bottom edge, with room for a two-line title */
    --pic: min(36vw, 100dvh - 1.2rem);
    column-gap: 0.75rem; height: 100dvh; padding: max(0.6rem, (100dvh - max(var(--pic), 8.2rem)) / 2) 0.75rem; background: var(--bg); overflow: hidden;
  }
  .picture { grid-area: picture; align-self: center; width: var(--pic); border-radius: 0.6rem; overflow: hidden; }
  .words { grid-area: words; display: grid; align-content: start; min-width: 0; min-height: 0; }
  .title { display: -webkit-box; overflow: hidden; -webkit-box-orient: vertical; line-clamp: 2; -webkit-line-clamp: 2; font-size: var(--t-16-8); font-weight: 700; line-height: 1.25; overflow-wrap: anywhere; }
  .artist, .brand, .time, .shut { font-size: var(--t-12-8); }
  .artist, .brand, .time { color: var(--muted); }
  .brand { grid-area: brand; font-weight: 700; line-height: 1.65; }
  .seek { grid-area: seek; min-width: 0; }
  .time { grid-area: time; align-self: center; font-variant-numeric: tabular-nums; }
  .play { grid-area: play; justify-self: end; }
  .shut { grid-area: 3 / 2 / 4 / 4; min-width: 0; }

  @media (max-height: 149px) { .title { line-clamp: 1; -webkit-line-clamp: 1; } }
  /* a strip: cover, name, play, and the seek bar under the name */
  @media (max-height: 129px) {
    .track-embed { grid-template: 'picture words play' auto 'picture seek play' auto / auto minmax(0, 1fr) auto; align-content: center; --pic: min(24vw, 100dvh - 0.8rem); padding-block: 0.4rem; }
    .play { align-self: center; }
    .shut { grid-area: play; align-self: center; }
    .brand, .time { display: none; }
  }
  /* room to spare: a big cover */
  @media (min-height: 260px) and (min-width: 480px) {
    .track-embed { --pic: min(44vw, 100dvh - 1.8rem, 24rem); column-gap: 1.25rem; padding-inline: 0.9rem; }
    .title { font-size: 1.4rem; line-clamp: 3; -webkit-line-clamp: 3; }
    .artist { font-size: var(--t-16); }
    .seek { margin-top: 0.75rem; }
  }
  /* upright: the cover on top, as wide as fits */
  @media (min-height: 260px) and (max-aspect-ratio: 6/5) {
    .track-embed { grid-template: 'picture picture' minmax(0, 1fr) 'seek seek' auto 'words play' auto 'time brand' auto / minmax(0, 1fr) auto; --pic: min(100%, 100dvh - 8.7rem); padding: 0.75rem; }
    .picture { justify-self: center; }
    .title { font-size: var(--t-16-8); line-clamp: 2; -webkit-line-clamp: 2; }
    .artist { font-size: var(--t-12-8); }
    .seek { margin-top: 0.4rem; }
    .play { align-self: center; }
    .shut { grid-area: 2 / 1 / 3 / 3; padding-block: 0.4rem; }
  }
  @media (max-width: 299px) and (max-height: 259px) { .track-embed { column-gap: 0; } .picture, .brand { display: none; } }
</style>
