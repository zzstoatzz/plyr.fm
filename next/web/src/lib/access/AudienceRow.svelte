<script lang="ts">
  import type { Track } from '@plyr/next-core/api';
  import { audienceTitle, trackAudience } from '@plyr/next-core/access/audience';
  import Icon from '$lib/ui/Icon.svelte';

  // the artist's own track: what's set now, in words, and the way to change it
  let { track }: { track: Track } = $props();
  const audience = $derived(trackAudience(track));
  const href = $derived(`/edit-track/${encodeURIComponent(track.id)}#who-can-listen`);
</script>

<a class="row" {href} aria-label="who can listen: {audienceTitle(audience)}. change">
  <Icon name={audience === 'everyone' ? 'globe' : audience === 'supporters' ? 'tag' : 'user'} size={18} />
  <span class="text"><small>who can listen</small><b>{audienceTitle(audience)}</b></span>
  <span class="change">change</span>
</a>

<style>
  .row { display: inline-flex; align-items: center; gap: 0.65rem; min-height: 3rem; max-width: 100%; padding: 0.35rem 0.4rem 0.35rem 0.9rem; border: 1px solid var(--line); border-radius: 999px; color: var(--text); text-decoration: none; }
  .row:hover { background: var(--hover); text-decoration: none; }
  .row :global(svg) { flex: none; color: var(--accent); }
  .text { display: grid; min-width: 0; line-height: 1.2; text-align: left; }
  .text small { color: var(--muted); font-size: var(--t-12-8); }
  .text b { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .change { flex: none; padding: 0.45rem 0.9rem; border-radius: 999px; background: var(--raised); color: var(--accent); font-weight: 700; font-size: var(--t-14); }
</style>
