<script lang="ts">
  import { resolve } from '$app/paths';
  import { trackIdFromUri } from '@plyr/next-core/api';
  import { ringArcs, type PillItem } from '@plyr/next-core/job-pill';
  import { uploadPillItems } from '@plyr/next-core/publishing/upload-pill';
  import type { MediaFile } from '@plyr/next-core/publishing/private-music';
  import { auth } from '$lib/auth';
  import { jobPill, pill } from '$lib/job-pill.svelte';
  import { uploadActivity } from '$lib/upload-activity.svelte';

  type Cover = MediaFile | string;
  let owner = $state(auth.getAuth().did);
  let online = $state(typeof navigator === 'undefined' || navigator.onLine);
  let open = $state(false);
  let button = $state<HTMLButtonElement>();
  let panel = $state<HTMLElement>();

  $effect(() => auth.subscribe(() => { owner = auth.getAuth().did; }));
  $effect(() => {
    const change = () => { online = navigator.onLine; };
    addEventListener('online', change); addEventListener('offline', change);
    return () => { removeEventListener('online', change); removeEventListener('offline', change); };
  });
  $effect(() => {
    jobPill.update(uploadPillItems<Cover>(uploadActivity.jobs.filter(job => job.owner === owner), online, job => job.cover,
      uri => resolve('/(app)/track/[id]', { id: trackIdFromUri(uri) })));
  });

  const view = $derived(pill.view);
  // the grown pill replaces the button, so the list closes rather than strand focus
  $effect(() => { if (!view || view.stage === 'finished') open = false; });

  const urls = new Map<Blob, string>();
  // a picked cover's url goes once it leaves the pill
  $effect(() => {
    const keep = new Set<unknown>(view?.covers ?? []);
    for (const [blob, url] of urls) if (!keep.has(blob)) { URL.revokeObjectURL(url); urls.delete(blob); }
  });
  function coverUrl(cover: Cover | undefined) {
    if (!cover) return undefined;
    if (typeof cover === 'string') return cover;
    if (typeof Blob !== 'undefined' && cover instanceof Blob) {
      let url = urls.get(cover);
      if (!url) { url = URL.createObjectURL(cover); urls.set(cover, url); }
      return url;
    }
    return cover.uri;
  }
  // no picture yet: a tile tinted by the name, so the same album always looks the same
  function tint(name: string) {
    let hash = 0;
    for (const char of name) hash = (hash * 31 + char.charCodeAt(0)) | 0;
    const hue = Math.abs(hash) % 360;
    return `linear-gradient(135deg, hsl(${hue} 55% 48%), hsl(${(hue + 70) % 360} 60% 62%))`;
  }

  const ring = $derived(view ? ringArcs(view.arcs, 18) : undefined);
  const covers = $derived(view ? (view.covers.length ? view.covers.map(coverUrl) : [undefined]) : []);
  const href = $derived(view?.href ? (view.total > 1 ? resolve('/(app)/portal') : view.href) : undefined);
  let stoppable = $state<string[]>([]);
  // only what the queue can still stop; a job already writing its record finishes

  function close(refocus = true) {
    open = false;
    if (refocus) button?.focus();
  }
  $effect(() => {
    const ids = view?.items.filter(item => item.state !== 'done' && item.state !== 'problem').map(item => item.id) ?? [];
    if (!ids.length) { stoppable = []; return; }
    void import('$lib/upload').then(({ uploadQueue }) => { stoppable = ids.filter(id => uploadQueue.stoppable(id)); });
  });
  async function stopAll() {
    const { uploadQueue } = await import('$lib/upload');
    await uploadQueue.stop(stoppable.filter(id => uploadQueue.stoppable(id))).catch(() => undefined);
  }
  function outside(event: PointerEvent) {
    if (open && panel && !panel.contains(event.target as Node) && !button?.contains(event.target as Node)) close(false);
  }
  const mark = (item: PillItem<Cover>) => item.state === 'done' ? '✓' : '';
</script>

<svelte:window onpointerdown={outside} onkeydown={event => { if (open && event.key === 'Escape') close(); }} />

{#snippet art(size: number)}
  <span class="art" style:width="{size}px" style:height="{size}px">
    {#each covers as cover, index (index)}
      <span class="cover" style:background-image={cover ? `url("${cover}")` : tint(view?.title ?? '')}></span>
    {/each}
  </span>
{/snippet}

{#if view && ring}
  <div class="job-pill" data-stage={view.stage}>
    {#if open}
      <div class="panel" role="dialog" aria-label={view.title} tabindex="-1" bind:this={panel}>
        <header>
          {@render art(40)}
          <strong>{view.title}</strong>
          {#if stoppable.length}<button type="button" class="chip" onclick={stopAll}>stop</button>{/if}
          {#if view.stage !== 'going'}<button type="button" class="chip" onclick={() => { jobPill.dismiss(); close(); }}>clear</button>{/if}
        </header>
        <ol>
          {#each view.items as item (item.id)}
            <li title={item.detail}>
              <span class="name" class:dim={item.state === 'waiting'}>{item.title}</span>
              {#if item.state === 'problem'}
                <span class="reason">{item.reason}</span>
                <a class="fix" href={resolve('/(app)/upload')} onclick={() => close(false)}>fix</a>
              {:else if item.state === 'done'}
                {#if item.href}<a class="done" href={item.href} aria-label="open {item.title}" onclick={() => close(false)}>{mark(item)}</a>{:else}<span class="done">{mark(item)}</span>{/if}
              {:else}
                {#if item.word}<span class="word">{item.word}</span>{/if}
                <span class="mini" class:paused={item.state === 'paused'} style:--p="{Math.round((item.progress ?? 0) * 100)}%"></span>
              {/if}
            </li>
          {/each}
        </ol>
      </div>
    {/if}

    {#if view.stage === 'finished'}
      <div class="pill grown" role="status">
        {@render art(44)}
        <span class="what"><strong>{view.title}</strong><small>up</small></span>
        {#if href}<a class="open" {href}>open</a>{/if}
      </div>
    {:else}
      <button type="button" class="pill" class:paused={view.paused} class:problem={view.stage === 'problem'} class:leaving={view.stage === 'leaving'}
        aria-expanded={open} aria-label={view.announce} bind:this={button} onclick={() => { open = !open; }}>
        <span class="ring">
          <svg viewBox="0 0 40 40" aria-hidden="true">
            {#each ring.arcs as arc, index (index)}
              <circle cx="20" cy="20" r="18" class="track" stroke-dasharray="{arc.length} {ring.circumference}" transform="rotate({arc.rotate} 20 20)" />
              {#if arc.filled > 0}<circle cx="20" cy="20" r="18" class="fill" class:amber={arc.problem} stroke-dasharray="{arc.filled} {ring.circumference}" transform="rotate({arc.rotate} 20 20)" />{/if}
            {/each}
          </svg>
          {@render art(28)}
          {#if view.stage === 'leaving'}<span class="check">✓</span>{/if}
        </span>
        {#if view.stage !== 'leaving'}<span class="label" class:amber={view.stage === 'problem'}>{view.label}</span>{/if}
        {#if view.stage === 'problem' && view.total > 1}<span class="amber">· {view.problems}</span>{/if}
      </button>
    {/if}
  </div>
{/if}

<style>
  .job-pill { position: relative; pointer-events: auto; display: grid; justify-items: start; gap: 0.5rem; }
  .pill { display: inline-flex; align-items: center; gap: 0.55rem; height: 2.9rem; max-width: min(22rem, calc(100vw - 2rem)); padding: 0 0.95rem 0 0.35rem; border-radius: 999px;
    border: 1px solid var(--line); background: color-mix(in srgb, var(--surface) 92%, transparent); backdrop-filter: blur(12px); box-shadow: 0 0.5rem 1.5rem rgb(0 0 0 / 0.18);
    color: var(--text); font: inherit; font-size: var(--t-14); font-weight: 700; cursor: pointer; transition: transform 0.25s cubic-bezier(.2,.9,.3,1.2), padding 0.25s; }
  button.pill:hover { background: var(--hover); }
  button.pill:active { transform: scale(0.97); }
  .pill.leaving { padding: 0 0.35rem; }
  .ring { position: relative; width: 2.4rem; height: 2.4rem; flex: none; display: grid; place-items: center; }
  .ring svg { position: absolute; inset: 0; width: 100%; height: 100%; }
  .ring circle { fill: none; stroke-width: 3; stroke-linecap: round; transition: stroke-dasharray 0.6s ease; }
  .ring .track { stroke: color-mix(in srgb, var(--text) 16%, transparent); }
  .ring .fill { stroke: var(--accent); }
  .ring .amber, .amber { stroke: #f2c078; color: light-dark(#a35f00, #f2c078); }
  .pill.paused .ring { opacity: 0.45; }
  .pill.paused .label { color: var(--muted); font-weight: 500; }
  .art { position: relative; display: inline-flex; flex: none; }
  .art .cover { flex: none; width: 100%; height: 100%; border-radius: 50%; background-size: cover; background-position: center; }
  .art .cover + .cover { margin-left: -55%; box-shadow: 0 0 0 2px var(--surface); }
  .ring .art .cover { border-radius: 50%; }
  .check { position: absolute; inset: 0.4rem; display: grid; place-items: center; border-radius: 50%; background: rgb(0 0 0 / 0.45); color: #fff; font-size: var(--t-12); }
  .label { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-variant-numeric: tabular-nums; }
  .grown { height: auto; padding: 0.45rem 0.6rem 0.45rem 0.45rem; border-radius: 1.1rem; cursor: default; gap: 0.75rem; animation: grow 0.35s cubic-bezier(.2,.9,.3,1.2); }
  .grown .art .cover { border-radius: 0.6rem; }
  .what { display: grid; min-width: 0; }
  .what strong { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .what small { color: var(--muted); font-weight: 500; }
  .open { flex: none; display: inline-grid; place-items: center; min-height: 2.25rem; padding: 0 0.95rem; border-radius: 999px; background: var(--accent); color: var(--bg); font-weight: 700; text-decoration: none; }
  @keyframes grow { from { transform: scale(0.85); opacity: 0.4; } }
  .panel { position: absolute; bottom: calc(100% + 0.5rem); left: 0; width: min(20rem, calc(100vw - 1.5rem)); max-height: min(26rem, 60vh); overflow: auto; padding: 0.75rem; border-radius: 1rem;
    border: 1px solid var(--line); background: var(--surface); box-shadow: 0 1rem 2.5rem rgb(0 0 0 / 0.35); font-size: var(--t-14); }
  .panel header { display: flex; align-items: center; gap: 0.6rem; margin-bottom: 0.4rem; }
  .panel header .art .cover { border-radius: 0.5rem; }
  .panel header strong { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .chip { min-height: 2rem; padding: 0 0.8rem; border-radius: 999px; border: 0; background: var(--raised); color: var(--text); font: inherit; font-weight: 700; cursor: pointer; }
  .chip:hover { background: var(--hover); }
  .panel ol { margin: 0; padding: 0; list-style: none; counter-reset: n; }
  .panel li { counter-increment: n; display: flex; align-items: center; gap: 0.5rem; min-height: 2rem; }
  .panel li::before { content: counter(n, decimal-leading-zero); width: 1.4rem; flex: none; color: var(--muted); font-size: var(--t-12); font-variant-numeric: tabular-nums; }
  .name { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .name.dim { color: var(--muted); }
  .done { color: var(--accent); text-decoration: none; font-weight: 700; }
  .reason { color: light-dark(#a35f00, #f2c078); white-space: nowrap; }
  .fix { color: var(--accent); font-weight: 700; text-decoration: none; }
  .word { color: var(--muted); font-size: var(--t-12); white-space: nowrap; font-variant-numeric: tabular-nums; }
  .mini { width: 0.85rem; height: 0.85rem; flex: none; border-radius: 50%; background: conic-gradient(var(--accent) var(--p), color-mix(in srgb, var(--text) 18%, transparent) 0); }
  .mini.paused { opacity: 0.45; }
  @media (prefers-reduced-motion: reduce) { .pill, .ring circle, .grown { transition: none; animation: none; } }
</style>
