<script lang="ts">
  import type { TrackComment } from '@plyr/next-core/api';
  import { commentAuthor } from '@plyr/next-core/timed-comments';
  import { clock } from '$lib/tracks';
  import Icon from '$lib/ui/Icon.svelte';
  import BlockButton from '$lib/moderation/BlockButton.svelte';
  import { placePopover } from './popover';

  /** One ⋯ per comment: delete for your own, report or block for anyone else's. */
  let { comment, mine, remove, report }: { comment: TrackComment; mine: boolean; remove: () => void; report: (trigger: HTMLButtonElement) => void } = $props();
  let panel: HTMLDivElement;
  let trigger: HTMLButtonElement;
  let open = $state(false);
  const id = $props.id();
  const label = $derived(`Options for ${mine ? 'your' : `${commentAuthor(comment)}'s`} comment at ${clock(comment.timestamp_ms / 1000)}`);
  function pick(action: () => void) {
    panel.hidePopover();
    action();
  }
</script>

<button bind:this={trigger} class="icon-button more" type="button" aria-label={label} aria-controls={id} aria-expanded={open}
  onclick={() => { if (open) panel.hidePopover(); else { panel.showPopover(); placePopover(panel, trigger); panel.querySelector('button')?.focus(); } }}><Icon name="more" size={18} /></button>
<div bind:this={panel} {id} popover="auto" data-player-no-pull role="group" aria-label={label} class="menu" ontoggle={(event: ToggleEvent) => { open = event.newState === 'open'; }}>
  {#if mine}
    <button class="text-button danger" type="button" onclick={() => pick(remove)}><Icon name="trash" size={18} />delete comment</button>
  {:else}
    <button class="text-button" type="button" onclick={() => pick(() => report(trigger))}><Icon name="report" size={18} />report this comment</button>
    <BlockButton did={comment.author.did} name={commentAuthor(comment)} done={() => panel.hidePopover()} />
  {/if}
</div>

<style>
  .more { width: 2.75rem; height: 2.75rem; margin: -0.75rem -0.75rem -0.75rem auto; color: var(--faint); }
  .more:hover, .more[aria-expanded='true'] { color: var(--text); }
  .menu { position: fixed; inset: auto; margin: 0; width: min(15rem, calc(100vw - 1rem)); background: var(--surface); color: var(--text); border: 1px solid var(--line); border-radius: 0.8rem; padding: 0.4rem; box-shadow: 0 0.4rem 1.4rem rgb(0 0 0 / 0.13); }
  .menu button { width: 100%; justify-content: start; gap: 0.6rem; font-size: var(--t-14); }
  .danger { color: var(--danger); }
</style>
