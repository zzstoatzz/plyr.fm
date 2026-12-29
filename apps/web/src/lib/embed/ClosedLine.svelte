<script lang="ts">
  import type { Track } from '@plyr/next-core/api';
  import { buyWay } from '@plyr/next-core/access/play-refusal';
  import type { WayIn } from '@plyr/next-core/access/ways-in';
  import { trackRefusalWays } from '$lib/access/refusal-ways';
  import { artistName } from '$lib/tracks';

  // why a closed track or album doesn't play in an embed, and the one way on: the store that opens it, or its page
  // `brief` leaves the artist out, for a player that names them already
  let { track, href, brief = false }: { track: Track; href: string; brief?: boolean } = $props();
  let ways = $state.raw<WayIn[]>([]);
  $effect(() => {
    let live = true;
    void trackRefusalWays(track).then(found => { if (live) ways = found; });
    return () => { live = false; };
  });
  const buy = $derived(buyWay(ways));
</script>

<p>
  {#if !brief || !buy}<span class="truncate">{brief ? 'for some people' : `${artistName(track)} ${buy ? 'sells this one' : 'shares this one with some people'}`}</span>{/if}
  <a class:pill={brief} href={buy?.url ?? href} target="_blank" rel="noopener noreferrer">{buy ? 'buy it' : 'how to listen'}</a>
</p>

<style>
  p { display: flex; gap: 0.5rem; align-items: center; min-width: 0; margin: 0; color: var(--muted); font-size: var(--t-12-8); }
  a { flex: none; color: var(--accent); font-weight: 650; }
  .pill { margin-inline-start: auto; padding: 0.5rem 1rem; border-radius: 999px; background: var(--accent); color: var(--on-accent); }
</style>
