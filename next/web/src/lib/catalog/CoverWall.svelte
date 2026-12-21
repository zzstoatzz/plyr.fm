<script lang="ts">
  import type { Track } from '@plyr/next-core/api';
  import { monthRail, wallKey, wallMonths, wallTiles, type WallItem } from '@plyr/next-core/catalog/wall';
  import type { IconName } from '$lib/ui/Icon.svelte';
  import WallTile from './WallTile.svelte';

  // The you page's uploads as covers by month, with a rail of every month since the first upload beside them.
  // `months` off (a search, a filter or another sort) shows one flat wall in the given order.
  let { tracks, everything, months = true, badge, onpick }: {
    tracks: Track[]; everything: Track[]; months?: boolean; badge: (track: Track) => { icon: IconName; label: string } | undefined; onpick: (track: Track) => void;
  } = $props();

  const grouped = $derived(months ? wallMonths(tracks) : [{ key: 'all', label: '', count: tracks.length, items: tracks.map(track => ({ kind: 'track', track, big: false }) as WallItem) }]);
  const rail = $derived(months ? monthRail(everything) : []);
  let opened = $state<string>();
  // months opened past their first three rows
  let full = $state<string[]>([]);
  let current = $state<string>();
  let dragging = $state(false);
  let wall: HTMLElement;
  let railEl = $state<HTMLElement>();

  const fmt = (seconds: number | null | undefined) => seconds ? `${Math.floor(seconds / 60)}:${String(Math.floor(seconds % 60)).padStart(2, '0')}` : '';

  function jump(key: string) {
    const target = rail.find(month => month.key <= key && month.count) ?? rail.findLast(month => month.count);
    if (!target) return;
    current = target.key;
    wall.querySelector(`[data-month="${target.key}"]`)?.scrollIntoView({ block: 'start', behavior: dragging ? 'instant' : 'smooth' });
  }
  function fromPointer(event: PointerEvent) {
    if (!railEl) return;
    const box = railEl.getBoundingClientRect();
    const index = Math.min(rail.length - 1, Math.max(0, Math.floor((event.clientY - box.top) / box.height * rail.length)));
    jump(rail[index]!.key);
  }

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

<div class="wall-row">
  <div class="months" class:flat={!months} bind:this={wall}>
    {#each grouped as month (month.key)}
      {#if months}<h3 class="month" data-month={month.key}><span>{month.label}</span><small>{month.count} {month.count === 1 ? 'upload' : 'uploads'}</small></h3>{/if}
      <ul class="grid" role="list" aria-label={months ? month.label : 'your tracks'}>
        {#each months ? wallTiles(month, full.includes(month.key)) : month.items as item (wallKey(item))}
          {@const key = wallKey(item)}
          <li class:big={item.kind === 'track' && item.big}>
            <WallTile {item} big={item.kind === 'track' && item.big} open={opened === key} {badge}
              onselect={() => {
                if (item.kind === 'track') onpick(item.track);
                else if (item.kind === 'more') full = [...full, item.month];
                else opened = opened === key ? undefined : key;
              }} />
          </li>
          {#if (item.kind === 'album' || item.kind === 'batch') && opened === key}
            <li class="album-open">
              {#if item.kind === 'album'}<div><b>{item.name}</b><small>album · {item.tracks.length} tracks this month</small></div>
              {:else}<div><b>uploaded {item.label}</b><small>{item.tracks.length} tracks at once</small></div>{/if}
              <ol>
                {#each item.tracks as track, index (track.record.uri)}
                  <li><button type="button" onclick={() => onpick(track)}><i aria-hidden="true">{index + 1}</i><span>{track.metadata.title}</span><small>{fmt(track.metadata.duration_seconds)}</small></button></li>
                {/each}
              </ol>
            </li>
          {/if}
        {/each}
      </ul>
    {/each}
  </div>
  {#if rail.length > 1}
    <nav class="rail" aria-label="jump to a month" bind:this={railEl}
      onpointerdown={event => { dragging = true; railEl?.setPointerCapture(event.pointerId); fromPointer(event); }}
      onpointermove={event => { if (dragging) fromPointer(event); }}
      onpointerup={() => { dragging = false; }} onpointercancel={() => { dragging = false; }}>
      {#each rail as month (month.key)}
        <button type="button" class="notch" class:on={current === month.key} class:year={month.key.endsWith('-01')} disabled={!month.count} tabindex={month.count ? 0 : -1}
          aria-label={`${month.label}, ${month.count} ${month.count === 1 ? 'upload' : 'uploads'}`} onclick={() => jump(month.key)}>
          <span class="name">{month.key.endsWith('-01') ? `${month.year} ` : ''}{month.short}</span>
          <i style:width={`${month.count ? 4 + month.weight * 22 : 2}px`}></i>
        </button>
      {/each}
      {#if dragging && current}<span class="bubble" aria-hidden="true" style:top={`${rail.findIndex(month => month.key === current) / rail.length * 100}%`}>{rail.find(month => month.key === current)?.label}</span>{/if}
    </nav>
  {/if}
</div>

<style>
  .wall-row { container: wall / inline-size; display: grid; grid-template-columns: minmax(0, 1fr) auto; gap: 0.6rem; align-items: start; }
  .months { min-width: 0; }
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
  .album-open ol button { display: flex; align-items: center; gap: 0.5rem; width: 100%; min-height: 2.75rem; padding: 0; border: 0; background: none; color: var(--text); font-weight: 650; text-align: start; }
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
  .rail { position: sticky; top: 7rem; height: calc(100dvh - 13rem); max-height: 34rem; width: 1.9rem; display: flex; flex-direction: column; justify-content: space-between; touch-action: none; user-select: none; }
  .notch { flex: 1; display: flex; align-items: center; justify-content: flex-end; gap: 0.3rem; min-height: 0; padding: 0; border: 0; background: none; color: var(--muted); font-size: var(--t-10-5); cursor: pointer; }
  .notch:disabled { cursor: default; }
  .notch .name { display: none; white-space: nowrap; }
  .notch i { display: block; height: 4px; border-radius: 2px; background: currentColor; opacity: 0.55; }
  .notch.on { color: var(--accent); font-weight: 800; }
  .notch.on i { opacity: 1; height: 6px; }
  .bubble { position: absolute; right: calc(100% + 0.5rem); transform: translateY(-30%); padding: 0.3rem 0.65rem; border-radius: 0.75rem; background: var(--accent); color: var(--on-accent); font-size: var(--t-13-6); font-weight: 800; white-space: nowrap; box-shadow: 0 4px 14px rgb(0 0 0 / 0.25); pointer-events: none; }
  @media (min-width: 64rem) {
    .rail { width: 4.25rem; }
    .notch .name { display: inline; }
  }
</style>
