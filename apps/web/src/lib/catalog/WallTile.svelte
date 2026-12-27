<script lang="ts">
  import type { Track } from '@plyr/next-core/api';
  import { trackCover } from '@plyr/next-core/artwork';
  import { monthLabel, tileHue, wallMark, wallTracks, type WallItem } from '@plyr/next-core/catalog/wall';
  import Artwork from '$lib/ui/Artwork.svelte';
  import Icon, { type IconName } from '$lib/ui/Icon.svelte';

  // One cover on the you page wall, its name under it and nothing laid over the picture but small marks.
  let { item, big = false, open = false, badge, href, onselect }: {
    item: WallItem; big?: boolean; open?: boolean; badge?: (track: Track) => { icon: IconName; label: string } | undefined; /** a track's page; a stack has none and unfolds */ href?: string; onselect: () => void;
  } = $props();

  const tracks = $derived(wallTracks(item));
  const stack = $derived(item.kind === 'album' || item.kind === 'batch');
  const face = $derived(tracks.find(track => trackCover(track)) ?? tracks[0]);
  const cover = $derived(face && trackCover(face));
  const title = $derived(item.kind === 'track' ? item.track.metadata.title : item.kind === 'album' ? item.name : item.kind === 'batch' ? item.label : `${item.count} more`);
  const mark = $derived(badge && wallMark(item, badge));
  const plays = $derived(item.kind === 'track' ? item.track.metrics.play_count : 0);
  const label = $derived(
    item.kind === 'album' ? [item.name, 'album', `${item.tracks.length} ${item.tracks.length === 1 ? 'track' : 'tracks'}`, mark?.label].filter(Boolean).join(', ')
      : item.kind === 'batch' ? [`${item.tracks.length} uploads on ${item.label}`, mark?.label].filter(Boolean).join(', ')
        : item.kind === 'more' ? `show ${item.count} more from ${monthLabel(item.month)}`
          : [title, mark?.label, plays && `${plays} ${plays === 1 ? 'play' : 'plays'}`].filter(Boolean).join(', '));
</script>

<svelte:element this={href ? 'a' : 'button'} {href} type={href ? undefined : 'button'} role={href ? undefined : 'button'} class="tile" class:big class:stack class:more={item.kind === 'more'} class:bare={!cover && item.kind !== 'more'} aria-label={label} title={title}
  aria-expanded={stack || item.kind === 'more' ? open : undefined} style:--hue={tileHue(title)} onclick={onselect}>
  <span class="face">
    {#if item.kind === 'more'}<b class="plus">+{item.count}</b>
    {:else if cover}<Artwork src={cover} />
    {:else if stack}<span class="tally"><b>{tracks.length}</b>tracks</span><small class="kind">{item.kind === 'album' ? 'album' : 'uploaded together'}</small>
    {:else}<b class="words">{title}</b>{#if item.kind === 'track'}<small class="add"><Icon name="add" size={11} />add cover</small>{/if}{/if}
    {#if stack && cover}<span class="count">{tracks.length}</span>{/if}
    {#if mark}<span class="badge"><Icon name={mark.icon} size={13} /></span>{/if}
  </span>
  <span class="name">{item.kind === 'more' ? 'show all' : title}</span>
</svelte:element>

<style>
  .tile { position: relative; display: grid; gap: 0.3rem; width: 100%; padding: 0; border: 0; background: none; color: inherit; text-align: start; cursor: pointer; }
  .face { position: relative; display: block; aspect-ratio: 1; border-radius: 0.5rem; overflow: hidden; background: var(--raised); }
  .face :global(.artwork) { width: 100%; height: 100%; }
  .tile:hover { text-decoration: none; }
  .tile:focus-visible { outline: none; }
  .tile:focus-visible .face { outline: 3px solid var(--accent); outline-offset: 2px; }
  .tile:hover .face { filter: brightness(1.06); }
  .stack .face { overflow: visible; }
  .stack .face::before, .stack .face::after { content: ''; position: absolute; inset: 0; border-radius: inherit; background: var(--line); z-index: -1; }
  .stack .face::after { transform: translate(3px, -3px); }
  .stack .face::before { transform: translate(6px, -6px); opacity: 0.55; }
  .stack .face :global(.artwork) { border-radius: inherit; overflow: hidden; }
  .bare .face { display: flex; flex-direction: column; justify-content: space-between; padding: 0.55rem;
    background: light-dark(hsl(var(--hue) 42% 86%), hsl(var(--hue) 26% 20%)); color: light-dark(hsl(var(--hue) 45% 26%), hsl(var(--hue) 55% 80%)); }
  .tally { display: grid; font-size: var(--t-12); font-weight: 700; }
  .tally b { font-size: 1.9rem; line-height: 1; font-weight: 800; }
  .kind { font-size: var(--t-12); font-weight: 700; opacity: 0.8; }
  .more .face { display: grid; place-items: center; border: 1px dashed var(--line); background: none; color: var(--muted); }
  .plus { font-size: var(--t-18-4); font-weight: 800; color: var(--text); }
  .words { font-size: var(--t-15); line-height: 1.1; overflow: hidden; overflow-wrap: anywhere; display: -webkit-box; -webkit-box-orient: vertical; -webkit-line-clamp: 4; line-clamp: 4; }
  .big .words { font-size: 1.5rem; }
  .add { display: inline-flex; align-items: center; gap: 0.2rem; font-size: var(--t-12); font-weight: 700; opacity: 0.8; }
  .count { position: absolute; top: 0.4rem; left: 0.4rem; z-index: 2; padding: 0.05rem 0.5rem; border-radius: 999px; background: var(--accent); color: var(--on-accent); font-size: var(--t-12); font-weight: 800; }
  .badge { position: absolute; right: 0.35rem; bottom: 0.35rem; z-index: 2; display: grid; place-items: center; width: 1.4rem; height: 1.4rem; border-radius: 50%; background: var(--bg); color: var(--text); }
  .name { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-size: var(--t-12-8); font-weight: 600; color: var(--text); padding-inline: 0.1rem; }
  .big .name { font-size: var(--t-14); }
  .more .name { color: var(--muted); }
</style>
