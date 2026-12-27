<script lang="ts">
  import type { Track } from '@plyr/next-core/api';
  import { monthHeading, monthRail, railStops, wallKey, wallMonths, wallScore, wallTiles, type WallItem } from '@plyr/next-core/catalog/wall';
  import { narrowBlock, wallRows, wideBlocks } from '@plyr/next-core/catalog/wall-shape';
  import type { IconName } from '$lib/ui/Icon.svelte';
  import { fade } from '$lib/motion';
  import { trackHref } from '$lib/tracks';
  import WallTile from './WallTile.svelte';

  // The you page's uploads as covers by month, with a rail of every month since the first upload beside them.
  // `months` off (a search, a filter or another sort) shows one flat wall in the given order.
  // A cover opens its track's page and an album its album's.
  let { tracks, everything, months = true, badge, albumHref, onalbum }: {
    tracks: Track[]; everything: Track[]; months?: boolean; badge: (track: Track) => { icon: IconName; label: string } | undefined;
    albumHref: (name: string) => string | undefined;
    /** an album with no page of its own */
    onalbum: (name: string) => void;
  } = $props();

  const grouped = $derived(months ? wallMonths(tracks) : []);
  // a phone stacks months full width; a wider page sets them side by side, in rows about `across` small squares long
  let width = $state(0);
  const across = $derived(width >= 672 ? Math.max(6, Math.round(width / 118)) : 0);
  const rows = $derived(across
    ? wallRows(grouped.flatMap(month => wideBlocks(month, wallTiles(month, opened), wallScore)), across)
    : grouped.map(month => [narrowBlock(month, wallTiles(month, opened), wallScore)]));
  const rail = $derived(months ? monthRail(everything) : []);
  // stacks and long months that were unfolded
  let opened = $state<string[]>([]);
  const stops = $derived(railStops(rail));
  let current = $state<string>();
  // where the pointer is down the rail while dragging, and how tall the rail is
  let finger = $state(0);
  let railHeight = $state(0);
  let dragging = $state(false);
  // on a phone the rail waits until the page is scrolled into the wall, so it never runs behind the player
  let pinned = $state(false);
  let leaving: ReturnType<typeof setTimeout> | undefined;
  let wall: HTMLElement;
  let railEl = $state<HTMLElement>();

  const label = $derived(rail.find(month => month.key === current));

  function jump(index: number) {
    const target = rail[stops[index]!]!;
    if (dragging && target.key === current) return;
    current = target.key;
    wall.querySelector(`[data-month="${target.key}"]`)?.scrollIntoView({ block: 'start', behavior: dragging ? 'instant' : 'smooth' });
  }
  function fromPointer(event: PointerEvent) {
    if (!railEl) return;
    const y = event.clientY - railEl.getBoundingClientRect().top;
    finger = Math.min(railHeight, Math.max(0, y));
    jump(Math.min(rail.length - 1, Math.floor(finger / railHeight * rail.length)));
  }
  // The card leaves on its own timer: a moment after the finger lifts, or once it stops moving. Safari can drop
  // the event that says the finger lifted, so nothing waits for that alone.
  function hold(ms: number) {
    dragging = true;
    clearTimeout(leaving);
    leaving = setTimeout(leave, ms);
  }
  function leave() { clearTimeout(leaving); dragging = false; }
  const lift = () => { if (dragging) hold(600); };
  const place = () => { if (railEl) pinned = railEl.getBoundingClientRect().top <= parseFloat(getComputedStyle(railEl).top) + 1; };
  $effect(() => { if (railEl) place(); return () => clearTimeout(leaving); });
  // notches grow near the finger
  const swell = (index: number) => dragging ? Math.exp(-(((finger - (index + 0.5) / rail.length * railHeight) / 34) ** 2)) : 0;

  $effect(() => {
    if (!months) return;
    void grouped;
    const seen = new IntersectionObserver(entries => {
      for (const entry of entries) if (entry.isIntersecting && !dragging) current = (entry.target as HTMLElement).dataset.month;
    }, { rootMargin: '-20% 0px -70% 0px' });
    for (const heading of wall.querySelectorAll('[data-month]')) seen.observe(heading);
    return () => seen.disconnect();
  });
</script>

<svelte:window onscroll={place} onresize={place} onwheel={leave}
  onpointerdowncapture={event => { if (dragging && !railEl?.contains(event.target as Node)) leave(); }} />

{#snippet tile(item: WallItem, big: boolean, named = false)}
  <WallTile {item} {badge} {big} {named} href={item.kind === 'track' ? trackHref(item.track) : item.kind === 'album' ? albumHref(item.name) : undefined}
    onselect={item.kind === 'track' ? undefined : () => {
      if (item.kind !== 'album') opened = [...opened, wallKey(item)];
      else if (!albumHref(item.name)) onalbum(item.name);
    }} />
{/snippet}

<div class="wall-row">
  <div class="months" bind:this={wall} bind:clientWidth={width}>
    {#each rows as blocks (wallKey(blocks[0]!.spots[0]!.item))}
      {@const spare = across - blocks.reduce((sum, block) => sum + block.cols, 0)}
      <div class="row" class:more={blocks[0]!.more}>
        {#each blocks as { month, cols, spots, more }, index (wallKey(spots[0]!.item))}
          <section class="month" class:beside={more && index} style:--cols={cols} aria-label={month.label}>
            {#if !more}<h3 data-month={month.key} title={`${month.count} ${month.count === 1 ? 'upload' : 'uploads'}`}>{monthHeading(month.key)}</h3>{/if}
            <ul class="block" role="list">
              {#each spots as { item, col, row, wide, tall, big } (wallKey(item))}
                <li style:grid-area={`${row} / ${col} / span ${tall} / span ${wide}`} style:--shape={across ? wide / tall : wide / 2 / tall}>{@render tile(item, big)}</li>
              {/each}
            </ul>
          </section>
        {/each}
        <!-- a last row that runs short keeps its squares the size of the others' -->
        {#if spare > 0 && blocks === rows.at(-1)}<div class="spare" style:--cols={spare}></div>{/if}
      </div>
    {:else}
      <ul class="flat" role="list" aria-label="your tracks">
        {#each tracks as track (track.record.uri)}<li>{@render tile({ kind: 'track', track }, false, true)}</li>{/each}
      </ul>
    {/each}
  </div>
  {#if rail.length > 1}
    <nav class="rail" class:pinned aria-label="jump to a month" bind:this={railEl} bind:clientHeight={railHeight}
      onpointerdown={event => { railEl?.setPointerCapture(event.pointerId); hold(1500); fromPointer(event); }}
      onpointermove={event => { if (railEl?.hasPointerCapture(event.pointerId)) { hold(1500); fromPointer(event); } }}
      onlostpointercapture={lift} ontouchend={lift} ontouchcancel={lift}>
      {#each rail as month, index (month.key)}
        <button type="button" class="notch" class:on={current === month.key} class:year={month.key.endsWith('-01')} disabled={!month.count} tabindex={month.count ? 0 : -1}
          aria-label={`${month.label}, ${month.count} ${month.count === 1 ? 'upload' : 'uploads'}`} onclick={() => jump(index)}>
          <span class="name">{month.key.endsWith('-01') ? `${month.year} ` : ''}{month.short}</span>
          <i style:--weight={month.count ? month.weight : undefined} style:--near={swell(index)}></i>
        </button>
      {/each}
      {#if dragging && label}
        <span class="label" aria-hidden="true" out:fade={{ fade: 'quick' }} style:top={`${finger}px`}><b>{label.label.split(' ')[0]}</b><small>{label.year} · {label.count} {label.count === 1 ? 'upload' : 'uploads'}</small></span>
      {/if}
    </nav>
  {/if}
</div>

<style>
  .wall-row { container: wall / inline-size; display: grid; grid-template-columns: minmax(0, 1fr) 0; align-items: start; }
  /* keeps tile badges under the month card */
  .months { min-width: 0; isolation: isolate; }
  .months { --gap: 0.375rem; padding-top: 1rem; }
  .row { --apart: 1.25rem; display: flex; align-items: end; gap: var(--apart); }
  .row + .row { margin-top: 1.75rem; }
  /* a long month carries on without a heading: beside the last of it, or on the next line */
  .row + .row.more:not(:has(h3)) { margin-top: var(--gap); }
  .month.beside { margin-inline-start: calc(var(--gap) - var(--apart)); }
  /* a row's width is shared by the square, so every month in it has squares the same size */
  .month, .spare { flex: var(--cols) 1 calc((var(--cols) - 1) * var(--gap)); min-width: 0; }
  .month h3 { margin: 0 0 0.6rem; font-size: 1.4rem; line-height: 1.2; font-weight: 800; letter-spacing: -0.01em; white-space: nowrap; scroll-margin-top: 8.75rem; }
  .block { display: grid; grid-template-columns: repeat(var(--cols), minmax(0, 1fr)); gap: var(--gap); margin: 0; padding: 0; list-style: none; }
  .block li { min-width: 0; aspect-ratio: var(--shape); }
  .flat { display: grid; grid-template-columns: repeat(auto-fill, minmax(min(7rem, 30%), 1fr)); gap: 0.95rem 0.5rem; margin: 0; padding: 0; list-style: none; }
  .flat li { min-width: 0; }
  .rail { position: sticky; top: 9rem; height: calc(100svh - 10rem - var(--chrome-bottom, 0rem)); max-height: 34rem; width: clamp(1rem, 3vw, 2.25rem); justify-self: end; margin-inline-end: calc(-1 * clamp(1rem, 3vw, 2.25rem)); display: flex; flex-direction: column; justify-content: space-between; touch-action: none; user-select: none; -webkit-user-select: none; }
  .rail { transition: opacity var(--fade-quick); }
  .rail:not(.pinned) { opacity: 0; pointer-events: none; }
  .notch { position: relative; flex: 1; display: flex; align-items: center; justify-content: flex-end; gap: 0.3rem; min-height: 0; padding: 0 0.2rem 0 0; border: 0; background: none; color: var(--muted); font-size: var(--t-10-5); cursor: pointer; }
  .notch:disabled { cursor: default; }
  .notch .name { display: none; white-space: nowrap; }
  .notch i { display: block; flex: none; width: calc(4px + var(--weight, 0) * 4px + var(--near, 0) * 5px); height: 3px; border-radius: 2px; background: currentColor; opacity: 0.6; }
  .notch:disabled i { width: 3px; opacity: 0.3; }
  .notch.on { color: var(--accent); font-weight: 800; }
  .notch.on i { opacity: 1; }
  .label { position: absolute; z-index: 4; right: calc(100% + 4.5rem); transform: translateY(-50%); display: grid; align-content: center; width: 10.5rem; height: 4.5rem; padding: 0 1.1rem; border: 1px solid color-mix(in srgb, var(--text) 28%, transparent); border-radius: 1.1rem; background: var(--raised); color: var(--text); box-shadow: 0 8px 24px rgb(0 0 0 / 0.3); white-space: nowrap; pointer-events: none; }
  .label b { font-size: 1.55rem; line-height: 1.2; font-weight: 800; }
  .label small { color: var(--muted); font-size: var(--t-14); font-variant-numeric: tabular-nums; }
  @media (min-width: 64rem) {
    .wall-row { grid-template-columns: minmax(0, 1fr) auto; gap: 0.6rem; }
    .rail:not(.pinned) { opacity: 1; pointer-events: auto; }
    .rail { top: 7rem; height: calc(100dvh - 13rem); width: 4.5rem; margin-inline-end: 0; }
    .notch i { width: calc(4px + var(--weight, 0) * 18px + var(--near, 0) * 8px); }
    .notch .name { display: inline; }
    .label { right: calc(100% + 0.75rem); width: 12rem; }
  }
</style>
