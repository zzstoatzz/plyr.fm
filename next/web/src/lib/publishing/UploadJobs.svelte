<script lang="ts">
  import { trackIdFromUri } from '@plyr/next-core/api';
  import type { PillItem } from '@plyr/next-core/job-pill';
  import { sayFailure } from '@plyr/next-core/plain-error';
  import { uploadPillItems, uploadSections } from '@plyr/next-core/publishing/upload-pill';
  import { uploadQueue } from '$lib/upload';
  import { toast } from '$lib/toast.svelte';

  type Cover = ReturnType<typeof uploadQueue.snapshot>[number]['cover'];
  let { jobs, disabled, edit }: { jobs: ReturnType<typeof uploadQueue.snapshot>; disabled: boolean; edit: (id: string) => void } = $props();
  const sections = $derived(uploadSections(uploadPillItems(jobs, true, job => job.cover, uri => `/track/${trackIdFromUri(uri)}`)));
  // lone tracks share one list; each album is its own
  const lone = $derived(sections.flatMap(section => section.kind === 'track' ? [section.item] : []));

  const urls = new WeakMap<Blob, string>();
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
  // no picture yet: a tint from the name, the same one the pill uses
  function tint(name: string) {
    let hash = 0;
    for (const char of name) hash = (hash * 31 + char.charCodeAt(0)) | 0;
    const hue = Math.abs(hash) % 360;
    return `linear-gradient(135deg, hsl(${hue} 55% 48%), hsl(${(hue + 70) % 360} 60% 62%))`;
  }
  const art = (cover: Cover | undefined, name: string) => { const url = coverUrl(cover); return url ? `url("${url}") center / cover` : tint(name); };
  function retry(id: string) {
    void uploadQueue.retry(id).catch(failure => { toast.error(sayFailure(failure, 'couldn’t start it again. choose the file again below.')); });
  }
</script>

{#snippet mark(item: PillItem<Cover>)}
  {#if item.state === 'done'}<span class="mark done" aria-hidden="true">✓</span>
  {:else if item.state === 'problem'}<span class="mark problem" aria-hidden="true">!</span>
  {:else}<span class="mark ring" class:dim={item.state !== 'moving'} style:--p="{Math.round(Math.max(item.state === 'waiting' ? 0 : 0.04, item.progress ?? 0) * 100)}%" aria-hidden="true"></span>{/if}
{/snippet}

{#snippet row(item: PillItem<Cover>, number?: number)}
  {@const below = item.state === 'problem' ? item.reason : number === undefined ? (item.state === 'done' ? 'up' : item.word) : undefined}
  {@const again = item.state === 'problem' && uploadQueue.retryable(item.id)}
  {@const fix = item.state === 'problem' && !again && uploadQueue.editable(item.id)}
  {@const open = item.href && (item.state === 'done' || item.state === 'problem') ? item.href : undefined}
  <li class="row" class:numbered={number !== undefined} title={item.detail} aria-label={item.detail}>
    {#if number === undefined}<span class="art" style:background={art(item.cover, item.title)}></span>
    {:else}<span class="n">{String(number).padStart(2, '0')}</span>{/if}
    <span class="text">
      {#if open}<a class="name open" href={open} aria-label="open {item.title}">{item.title}</a>
      {:else}<span class="name" class:dim={item.state === 'waiting'}>{item.title}</span>{/if}
      {#if below}<span class="below" class:problem={item.state === 'problem'}>{below}</span>{/if}
    </span>
    {#if again}<button type="button" class="remedy" onclick={() => retry(item.id)} {disabled} aria-label="try {item.title} again">↻ try again</button>
    {:else if fix}<button type="button" class="remedy" onclick={() => edit(item.id)} {disabled} aria-label="fix {item.title}">fix</button>
    {:else}{@render mark(item)}{/if}
  </li>
{/snippet}

{#if jobs.length}
  <section class="jobs" aria-live="polite">
    <h2>your uploads</h2>
    {#if lone.length}<ul aria-label="Upload queue">{#each lone as item (item.id)}{@render row(item)}{/each}</ul>{/if}
    {#each sections as section (section.kind === 'album' ? `album:${section.name}` : section.item.id)}
      {#if section.kind === 'album'}
        <div class="album">
          <span class="art big" style:background={art(section.cover, section.name)}></span>
          <span class="text">
            <strong>{section.name}</strong>
            <span class="below">{section.done} of {section.items.length} up</span>
            <span class="seg" aria-hidden="true">{#each section.items as item (item.id)}<i class:on={item.state === 'done'} class:bad={item.state === 'problem'}></i>{/each}</span>
          </span>
        </div>
        <ol aria-label={section.name}>{#each section.items as item, index (item.id)}{@render row(item, index + 1)}{/each}</ol>
      {/if}
    {/each}
  </section>
{/if}

<style>
  .jobs { display: grid; gap: 0.35rem; }
  .jobs h2 { font-size: var(--t-15); color: var(--muted); }
  ol, ul { margin: 0; padding: 0; list-style: none; display: grid; }
  ul + .album, ol + .album { border-top: 1px solid var(--line); padding-top: 0.4rem; margin-top: 0.3rem; }
  .album { display: flex; align-items: center; gap: 0.75rem; padding: 0.35rem 0.25rem 0.6rem; }
  .album strong { display: block; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .seg { display: flex; gap: 3px; margin-top: 0.3rem; }
  .seg i { flex: 1; height: 4px; border-radius: 2px; background: color-mix(in srgb, var(--text) 16%, transparent); }
  .seg i.on { background: var(--accent); }
  .seg i.bad { background: #f2c078; }
  .row { position: relative; display: flex; align-items: center; gap: 0.75rem; min-height: 3.6rem; padding: 0 0.25rem; border-radius: 0.75rem; }
  .row.numbered { min-height: 3.1rem; gap: 0.6rem; }
  .row:has(.open):hover { background: color-mix(in srgb, var(--text) 6%, transparent); }
  .open::after { content: ''; position: absolute; inset: 0; border-radius: inherit; }
  .art { width: 2.75rem; height: 2.75rem; flex: none; border-radius: 0.55rem; }
  .art.big { width: 3.6rem; height: 3.6rem; border-radius: 0.7rem; }
  .n { width: 1.4rem; flex: none; color: var(--muted); font-size: var(--t-12); font-variant-numeric: tabular-nums; }
  .text { flex: 1; min-width: 0; display: grid; }
  .name { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; color: inherit; text-decoration: none; }
  .name.dim, .below { color: var(--muted); }
  .below { font-size: var(--t-12); font-variant-numeric: tabular-nums; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  .below.problem { color: light-dark(#a35f00, #f2c078); }
  .mark { width: 1.35rem; height: 1.35rem; flex: none; display: grid; place-items: center; border-radius: 50%; font-size: var(--t-12); font-weight: 800; }
  .mark.done { background: var(--accent); color: var(--on-accent, #fff); }
  .mark.problem { background: #f2c078; color: #1a1205; }
  .mark.ring { background: conic-gradient(var(--accent) var(--p), color-mix(in srgb, var(--text) 18%, transparent) 0);
    mask: radial-gradient(circle, transparent 0.45rem, #000 0.48rem); }
  .mark.ring.dim { opacity: 0.45; }
  .remedy { position: relative; z-index: 1; flex: none; min-height: 2rem; padding: 0 0.8rem; border: 0; border-radius: 999px; background: var(--accent); color: var(--on-accent, #fff); font: inherit; font-weight: 700; cursor: pointer; }
</style>
