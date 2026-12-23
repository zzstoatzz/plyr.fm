<script lang="ts">
  import type { Track } from '@plyr/next-core/api';
  import { trackArtwork } from '@plyr/next-core/artwork';
  import { shortDate } from '@plyr/next-core/dates';
  import { isPrivateTrack } from '@plyr/next-core/track-access';
  import { player } from '$lib/player.svelte';
  import { toast } from '$lib/toast.svelte';
  import { trackHref } from '$lib/tracks';
  import Artwork from '$lib/ui/Artwork.svelte';
  import Icon from '$lib/ui/Icon.svelte';
  import PlayButton from '$lib/ui/PlayButton.svelte';
  import Sheet from '$lib/ui/Sheet.svelte';

  // Everything about one of your tracks from the you page wall: play, queue, edit, share, delete.
  let { who, queue, ondelete }: { who: (track: Track) => string; queue: () => Track[]; ondelete: (track: Track) => void } = $props();
  let sheet: Sheet;
  let track = $state.raw<Track>();
  export function open(next: Track) { track = next; sheet.show(); }

  const hidden = $derived(!!track && isPrivateTrack(track));
  const facts = $derived(track ? [who(track), !hidden && `${track.metrics.play_count.toLocaleString()} ${track.metrics.play_count === 1 ? 'play' : 'plays'}`, shortDate(new Date(track.metadata.created_at))].filter(Boolean).join(' · ') : '');

  function play() {
    if (!track) return;
    const list = queue();
    player.play(track, list.some(item => item.record.uri === track!.record.uri) ? list : [track], 'your uploads');
    sheet.close();
  }
  async function share() {
    if (!track) return;
    const url = location.origin + trackHref(track);
    try {
      if (navigator.share) await navigator.share({ title: track.metadata.title, url });
      else { await navigator.clipboard.writeText(url); toast.add('link copied', 'success'); }
    } catch (failure) {
      if (!(failure instanceof DOMException && failure.name === 'AbortError')) toast.add('could not copy the link', 'error');
    }
  }
</script>

<Sheet bind:this={sheet} title={track?.metadata.title ?? 'track'} subtitle={facts}>
  {#if track}
    <div class="body">
      <a class="cover" href={trackHref(track)} aria-hidden="true" tabindex="-1"><Artwork src={trackArtwork(track)} /></a>
      <div class="main">
        <PlayButton class="pill primary" text size={16} name={track.metadata.title} context={{ kind: 'tracks', tracks: [track] }} start={play} />
        {#if !hidden}<button type="button" class="pill" onclick={() => { player.enqueue(track!); sheet.close(); }}><Icon name="add_to_queue" size={17} />add to queue</button>{/if}
      </div>
    </div>
    <ul class="options">
      <li><a href={`/edit-track/${track.id}?return_to=%2Fportal`}><Icon name="edit" size={18} />edit details</a></li>
      <li><a href={trackHref(track)}><Icon name="chevron" size={18} />open the track</a></li>
      {#if !hidden}<li><button type="button" onclick={share}><Icon name="share" size={18} />share</button></li>{/if}
      {#if !hidden}<li><button type="button" class="danger" onclick={() => { const target = track!; sheet.close(); ondelete(target); }}><Icon name="trash" size={18} />delete</button></li>{/if}
    </ul>
  {/if}
</Sheet>

<style>
  .body { display: flex; gap: 0.9rem; align-items: center; padding: 0 1rem 0.75rem; }
  .cover { width: 5.25rem; flex: none; border-radius: 0.5rem; overflow: hidden; }
  .main { flex: 1; display: grid; gap: 0.5rem; }
  .main :global(.pill) { display: inline-flex; align-items: center; justify-content: center; gap: 0.45rem; min-height: 2.75rem; border: 0; border-radius: 0.8rem; background: var(--raised); color: var(--text); font-weight: 800; font-size: var(--t-15); }
  .main :global(.pill.primary) { background: var(--accent); color: var(--on-accent); }
  .options { list-style: none; margin: 0; padding: 0 1rem 1rem; }
  .options li + li { border-top: 1px solid var(--line); }
  .options a, .options button { display: flex; align-items: center; gap: 0.75rem; width: 100%; min-height: 3rem; padding: 0; border: 0; background: none; color: var(--text); font-weight: 700; text-align: start; }
  .options a:hover { text-decoration: none; }
  .options :global(svg) { color: var(--muted); }
  .options .danger, .options .danger :global(svg) { color: light-dark(#a3271f, #ff8f87); }
</style>
