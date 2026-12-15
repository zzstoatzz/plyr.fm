<script lang="ts">
  import Icon from '$lib/ui/Icon.svelte';
  import { placePopover } from '$lib/listening/popover';
  import BlockButton from './BlockButton.svelte';

  /** the artist page's ⋯, like iOS: report or block someone else's page, kept off the hero row so it fits a phone */
  let { did, name, report }: { did: string; name: string; report: (trigger: HTMLButtonElement) => void } = $props();
  let panel: HTMLDivElement;
  let trigger: HTMLButtonElement;
  let open = $state(false);
  const id = $props.id();
</script>

<button bind:this={trigger} class="hero-round" type="button" aria-label={`Options for ${name}`} aria-controls={id} aria-expanded={open}
  onclick={() => { if (open) panel.hidePopover(); else { panel.showPopover(); placePopover(panel, trigger); panel.querySelector('button')?.focus(); } }}><Icon name="more" /></button>
<div bind:this={panel} {id} popover="auto" role="group" aria-label={`Options for ${name}`} class="menu" ontoggle={(event: ToggleEvent) => { open = event.newState === 'open'; }}>
  <button class="text-button" type="button" onclick={() => { panel.hidePopover(); report(trigger); }}><Icon name="ph_flag" size={18} />report {name}</button>
  <BlockButton {did} {name} done={() => panel.hidePopover()} />
</div>

<style>
  .menu { position: fixed; inset: auto; margin: 0; width: min(15rem, calc(100vw - 1rem)); background: var(--surface); color: var(--text); border: 1px solid var(--line); border-radius: 0.8rem; padding: 0.4rem; box-shadow: 0 0.4rem 1.4rem rgb(0 0 0 / 0.13); }
  .menu button { width: 100%; justify-content: start; gap: 0.6rem; font-size: var(--t-14); }
</style>
