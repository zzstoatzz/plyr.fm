<script lang="ts">
  import type { Track } from '@plyr/next-core/api';
  import { trackCover } from '@plyr/next-core/artwork';
  import { tileHue, type WallItem } from '@plyr/next-core/catalog/wall';
  import Artwork from '$lib/ui/Artwork.svelte';
  import Icon, { type IconName } from '$lib/ui/Icon.svelte';

  // One cover on the you page wall: a track (lettered when it has no cover) or a stack of an album's tracks.
  let { item, big = false, open = false, badge, onselect }: {
    item: WallItem; big?: boolean; open?: boolean; badge?: (track: Track) => { icon: IconName; label: string } | undefined; onselect: () => void;
  } = $props();

  const face = $derived(item.kind === 'track' ? item.track : item.tracks.find(track => trackCover(track)) ?? item.tracks[0]!);
  const cover = $derived(trackCover(face));
  const title = $derived(item.kind === 'track' ? item.track.metadata.title : item.name);
  const mark = $derived(item.kind === 'track' ? badge?.(item.track) : undefined);
  const plays = $derived(item.kind === 'track' ? item.track.metrics.play_count : 0);
  const label = $derived(item.kind === 'album' ? `${title}, album, ${item.tracks.length} tracks` : [title, mark?.label, plays && `${plays} ${plays === 1 ? 'play' : 'plays'}`].filter(Boolean).join(', '));
</script>

<button type="button" class="tile" class:big class:stack={item.kind === 'album'} class:bare={!cover} aria-label={label}
  aria-expanded={item.kind === 'album' ? open : undefined} style:--hue={tileHue(title)} onclick={onselect}>
  <span class="face">
    {#if cover}<Artwork src={cover} />{:else}<b class="words">{title}</b>{#if item.kind === 'track'}<small class="add"><Icon name="plus" size={11} />add cover</small>{/if}{/if}
    {#if item.kind === 'album'}
      <span class="count">{item.tracks.length}</span>
      {#if cover}<span class="caption">{item.name}</span>{/if}
    {:else if cover}
      <span class="caption">{#if big}{title}{' · '}{/if}{plays} {plays === 1 ? 'play' : 'plays'}</span>
      <span class="hover" aria-hidden="true">{title}</span>
    {/if}
    {#if mark}<span class="badge"><Icon name={mark.icon} size={13} /></span>{/if}
  </span>
</button>

<style>
  .tile { position: relative; display: block; width: 100%; aspect-ratio: 1; padding: 0; border: 0; border-radius: 0.5rem; background: none; color: inherit; text-align: start; cursor: pointer; }
  .tile.big { grid-column: span 2; grid-row: span 2; }
  .face { position: absolute; inset: 0; border-radius: inherit; overflow: hidden; background: var(--raised); display: block; }
  .face :global(.artwork) { width: 100%; height: 100%; }
  .tile:focus-visible { outline: 3px solid var(--accent); outline-offset: 2px; }
  .stack::before, .stack::after { content: ''; position: absolute; inset: 0; border-radius: inherit; background: var(--line); }
  .stack::after { transform: translate(3px, -3px); }
  .stack::before { transform: translate(6px, -6px); opacity: 0.55; }
  .stack .face { z-index: 1; }
  .bare .face { display: flex; flex-direction: column; justify-content: space-between; padding: 0.55rem;
    background: light-dark(hsl(var(--hue) 42% 86%), hsl(var(--hue) 26% 20%)); color: light-dark(hsl(var(--hue) 45% 26%), hsl(var(--hue) 55% 80%)); }
  .stack.bare .face { padding-top: 2rem; }
  .words { font-size: var(--t-15); line-height: 1.1; overflow: hidden; overflow-wrap: anywhere; display: -webkit-box; -webkit-box-orient: vertical; -webkit-line-clamp: 4; line-clamp: 4; }
  .big .words { font-size: 1.5rem; }
  .add { display: inline-flex; align-items: center; gap: 0.2rem; font-size: var(--t-12); font-weight: 700; opacity: 0.8; }
  .count { position: absolute; top: 0.4rem; left: 0.4rem; z-index: 2; padding: 0.05rem 0.5rem; border-radius: 999px; background: var(--accent); color: var(--on-accent); font-size: var(--t-12); font-weight: 800; }
  .caption, .hover { position: absolute; inset: auto 0 0; padding: 1.1rem 0.45rem 0.35rem; color: #fff; font-size: var(--t-12); font-weight: 700; line-height: 1.2; text-shadow: 0 1px 3px rgb(0 0 0 / 0.6);
    background: linear-gradient(transparent, rgb(0 0 0 / 0.6)); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .stack .caption { white-space: normal; }
  .hover { display: none; }
  .big .caption { font-size: var(--t-14); white-space: normal; }
  @media (hover: hover) {
    .tile:not(.stack):hover .hover { display: block; white-space: normal; }
    .tile:not(.stack):hover .caption { display: none; }
  }
  .badge { position: absolute; right: 0.3rem; bottom: 0.3rem; z-index: 2; display: grid; place-items: center; width: 1.4rem; height: 1.4rem; border-radius: 50%; background: rgb(0 0 0 / 0.62); color: #fff; }
</style>
