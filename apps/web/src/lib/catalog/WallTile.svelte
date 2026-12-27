<script lang="ts">
  import type { Track } from '@plyr/next-core/api';
  import { trackCover } from '@plyr/next-core/artwork';
  import { monthLabel, tileHue, wallDay, wallMark, wallNote, wallTracks, type WallItem } from '@plyr/next-core/catalog/wall';
  import Artwork from '$lib/ui/Artwork.svelte';
  import Icon, { type IconName } from '$lib/ui/Icon.svelte';

  // One cover on the you page wall. In a month it fills its place with the day in the corner, and a big one carries its
  // name; `named` is the plain square with its name and a line about it underneath. With an `href` it's a link; without, it unfolds.
  let { item, big = false, named = false, href, badge, onselect }: {
    item: WallItem; big?: boolean; named?: boolean; href?: string; badge?: (track: Track) => { icon: IconName; label: string } | undefined; onselect?: () => void;
  } = $props();

  const tracks = $derived(wallTracks(item));
  const stack = $derived(item.kind === 'album' || item.kind === 'batch');
  const face = $derived(tracks.find(track => trackCover(track)) ?? tracks[0]);
  const cover = $derived(face && trackCover(face));
  const title = $derived(item.kind === 'track' ? item.track.metadata.title : item.kind === 'album' ? item.name : item.kind === 'batch' ? `uploaded ${item.label}` : `${item.count} more`);
  const mark = $derived(badge && wallMark(item, badge));
  const note = $derived(wallNote(item));
  const day = $derived(named ? undefined : wallDay(item));
  const label = $derived(item.kind === 'more' ? `show ${item.count} more from ${monthLabel(item.month)}`
    : [title, item.kind === 'album' && 'album', mark?.label, note].filter(Boolean).join(', '));
</script>

<svelte:element this={href ? 'a' : 'button'} {href} type={href ? undefined : 'button'} role={href ? undefined : 'button'} class="tile" class:named class:big class:stack
  class:more={item.kind === 'more'} class:bare={!cover && item.kind !== 'more'} aria-label={label} {title} style:--hue={tileHue(title)} onclick={onselect}>
  <span class="face">
    {#if item.kind === 'more'}<b class="plus">+{item.count}</b>
    {:else if cover}<Artwork src={cover} />
    {:else if named}<span class="plus"><Icon name="image" size={26} /></span>
    {:else}<b class="words">{title}</b>{/if}
    {#if day}<span class="day">{day}</span>{/if}
    {#if stack}<span class="count"><Icon name="library" size={14} />{tracks.length}</span>{/if}
    {#if big && cover}<b class="title">{title}</b>{/if}
    {#if mark}<span class="mark"><Icon name={mark.icon} size={15} /></span>{/if}
  </span>
  {#if named}<span class="name">{title}</span><small class="note">{note || mark?.label}</small>{/if}
</svelte:element>

<style>
  .tile { position: relative; display: block; width: 100%; height: 100%; padding: 0; border: 0; background: none; color: inherit; text-align: start; cursor: pointer; -webkit-touch-callout: none; }
  .tile:hover { text-decoration: none; }
  .face { position: relative; display: block; height: 100%; border-radius: 0.65rem; overflow: hidden; background: var(--raised); }
  .named .face { height: auto; aspect-ratio: 1; }
  .face :global(.artwork) { width: 100%; height: 100%; }
  .tile:focus-visible { outline: none; }
  .tile:focus-visible .face { outline: 3px solid var(--accent); outline-offset: 2px; }
  .tile:hover .face { filter: brightness(1.06); }
  /* white on the picture itself, with just enough soft shade behind it to read over a white cover */
  .face:has(:global(.artwork))::after { content: ''; position: absolute; inset: 0; pointer-events: none; background: radial-gradient(120% 90% at 0 0, rgb(0 0 0 / 0.55), transparent 45%); }
  .big .face:has(:global(.artwork))::after { background: radial-gradient(70% 55% at 0 0, rgb(0 0 0 / 0.5), transparent 60%), linear-gradient(to top, rgb(0 0 0 / 0.48), rgb(0 0 0 / 0.2) 16%, transparent 34%); }
  .stack .face:has(:global(.artwork))::before { content: ''; position: absolute; z-index: 1; inset: 0; pointer-events: none; background: radial-gradient(5.5rem 4rem at 100% 0, rgb(0 0 0 / 0.45), transparent); }
  .named .face::after { display: none; }
  .day, .count, .title, .mark { position: absolute; z-index: 1; color: #fff; line-height: 1; text-shadow: 0 1px 3px rgb(0 0 0 / 0.45); }
  .day { top: 0.6rem; left: 0.65rem; font-size: var(--t-16); font-weight: 700; font-variant-numeric: tabular-nums; }
  .count { top: 0.6rem; right: 0.6rem; display: flex; align-items: center; gap: 0.2rem; font-size: var(--t-12-8); font-weight: 700; }
  .title { left: 0.75rem; right: 2.2rem; bottom: 0.7rem; font-size: var(--t-16); line-height: 1.2; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .mark { right: 0.55rem; bottom: 0.55rem; filter: drop-shadow(0 1px 2px rgb(0 0 0 / 0.5)); }
  .bare .face { display: flex; align-items: flex-end; padding: 0.65rem;
    background: light-dark(hsl(var(--hue) 42% 86%), hsl(var(--hue) 26% 20%)); color: light-dark(hsl(var(--hue) 45% 26%), hsl(var(--hue) 55% 80%)); }
  .bare .day, .bare .count, .bare .mark { color: inherit; text-shadow: none; filter: none; }
  .more .face { display: grid; place-items: center; background: var(--surface); }
  .named.bare .face { display: grid; place-items: center; padding: 0; }
  .bare .plus { color: inherit; opacity: 0.7; }
  .plus { font-size: var(--t-18-4); font-weight: 800; color: var(--text); }
  .words { font-size: var(--t-14); line-height: 1.15; overflow: hidden; overflow-wrap: anywhere; display: -webkit-box; -webkit-box-orient: vertical; -webkit-line-clamp: 3; line-clamp: 3; }
  .big .words { font-size: var(--t-18-4); }
  .name, .note { display: block; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; padding-inline: 0.1rem; }
  .name { margin-top: 0.35rem; font-size: var(--t-12-8); line-height: 1.3; font-weight: 600; color: var(--text); }
  .note { font-size: var(--t-12); line-height: 1.35; color: var(--muted); }
</style>
