<script lang="ts">
  import type { Track } from '@plyr/next-core/api';
  import { monthRail, railStops, wallKey, wallMonths, wallTiles, type WallItem } from '@plyr/next-core/catalog/wall';
  import Icon, { type IconName } from '$lib/ui/Icon.svelte';
  import { fade } from '$lib/motion';
  import { clock, trackHref } from '$lib/tracks';
  import WallTile from './WallTile.svelte';

  // The you page's uploads as covers by month, with a rail of every month since the first upload beside them.
  // `months` off (a search, a filter or another sort) shows one flat wall in the given order.
  let { tracks, everything, months = true, badge }: {
    tracks: Track[]; everything: Track[]; months?: boolean; badge: (track: Track) => { icon: IconName; label: string } | undefined;
  } = $props();

  const grouped = $derived(months ? wallMonths(tracks) : [{ key: 'all', label: '', count: tracks.length, items: tracks.map(track => ({ kind: 'track', track, big: false }) as WallItem) }]);
  const rail = $derived(months ? monthRail(everything) : []);
  let opened = $state<string>();
  // months opened past their first three rows
  let full = $state<string[]>([]);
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

<div class="wall-row">
  <div class="months" class:flat={!months} bind:this={wall}>
    {#each grouped as month (month.key)}
      {#if months}<h3 class="month" data-month={month.key}><span>{month.label}</span><small>{month.count} {month.count === 1 ? 'upload' : 'uploads'}</small></h3>{/if}
      <ul class="grid" role="list" aria-label={months ? month.label : 'your tracks'}>
        {#each months ? wallTiles(month, full.includes(month.key)) : month.items as item (wallKey(item))}
          {@const key = wallKey(item)}
          <li class:big={item.kind === 'track' && item.big}>
            <WallTile {item} big={item.kind === 'track' && item.big} open={opened === key} {badge}
              href={item.kind === 'track' ? trackHref(item.track) : undefined} onselect={() => {
                if (item.kind === 'more') full = [...full, item.month];
                else if (item.kind !== 'track') opened = opened === key ? undefined : key;
              }} />
          </li>
          {#if (item.kind === 'album' || item.kind === 'batch') && opened === key}
            <li class="album-open">
              {#if item.kind === 'album'}<div><b>{item.name}</b><small>album · {item.tracks.length} {item.tracks.length === 1 ? 'track' : 'tracks'} this month</small></div>
              {:else}<div><b>uploaded {item.label}</b><small>{item.tracks.length} tracks at once</small></div>{/if}
              <ol>
                {#each item.tracks as track, index (track.record.uri)}
                  {@const mark = badge(track)}
                  <li><a href={trackHref(track)} aria-label={[track.metadata.title, mark?.label].filter(Boolean).join(', ')}><i aria-hidden="true">{index + 1}</i><span>{track.metadata.title}</span>{#if mark}<span class="mark" role="img" aria-label={mark.label}><Icon name={mark.icon} size={14} /></span>{/if}<small>{clock(track.metadata.duration_seconds)}</small></a></li>
                {/each}
              </ol>
            </li>
          {/if}
        {/each}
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
  .month { display: flex; justify-content: space-between; align-items: baseline; margin: 1rem 0.1rem 0.4rem; font-size: var(--t-15); scroll-margin-top: 7.5rem; }
  .month small { color: var(--muted); font-weight: 400; font-size: var(--t-13-6); }
  .grid { list-style: none; margin: 0; padding: 0; display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 0.75rem 0.4rem; align-items: start; }
  .grid > li.big { grid-column: span 2; grid-row: span 2; }
  .album-open { grid-column: 1 / -1; display: grid; gap: 0.4rem; padding: 0.7rem 0.8rem; border: 1px solid var(--line); border-radius: 0.75rem; background: var(--surface); margin: 0.15rem 0 0.3rem; }
  .album-open > div { display: grid; }
  .album-open small { color: var(--muted); font-size: var(--t-12-8); }
  .album-open ol { list-style: none; margin: 0; padding: 0; display: grid; grid-template-columns: repeat(auto-fill, minmax(13rem, 1fr)); column-gap: 1rem; }
  .album-open ol li { border-bottom: 1px solid var(--line); color: var(--muted); }
  .album-open ol i { width: 1.6rem; flex: none; color: var(--muted); font-style: normal; font-variant-numeric: tabular-nums; }
  .album-open ol span { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .album-open ol .mark { flex: none; display: flex; color: var(--muted); }
  .album-open ol a:hover { text-decoration: none; }
  .album-open ol a { display: flex; align-items: center; gap: 0.5rem; width: 100%; min-height: 2.75rem; padding: 0; border: 0; background: none; color: var(--text); font-weight: 650; text-align: start; }
  .album-open ol small { font-weight: 400; }
  /* wide: months flow on without row breaks, each starting with a label tile */
  @container wall (min-width: 42rem) {
    .months:not(.flat) { display: grid; grid-template-columns: repeat(auto-fill, minmax(7.5rem, 1fr)); gap: 0.75rem 0.4rem; align-items: start; }
    .months:not(.flat) .grid { display: contents; }
    .months:not(.flat) .grid > li.big { grid-column: auto; grid-row: auto; }
    .months:not(.flat) .month { aspect-ratio: 1; margin: 0; flex-direction: column; justify-content: flex-end; padding: 0.65rem; border: 1px dashed var(--line); border-radius: 0.5rem; }
    .months:not(.flat) .month span { font-size: var(--t-18-4); line-height: 1.1; }
    .flat .grid { grid-template-columns: repeat(auto-fill, minmax(7.5rem, 1fr)); gap: 0.75rem 0.4rem; }
  }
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
