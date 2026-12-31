<script lang="ts">
  import { ARTWORK_EDGE } from '@plyr/next-core/publishing/artwork-model';
  import { onDestroy, type Snippet } from 'svelte';
  import { coverImage } from '$lib/media/cover-image';
  import Icon from '$lib/ui/Icon.svelte';

  let { file = $bindable(), pending = $bindable(), disabled, current }: {
    file: File | undefined;
    pending: boolean;
    disabled: boolean;
    /** the cover it has now */
    current?: Snippet;
  } = $props();
  let error = $state('');
  let input: HTMLInputElement;
  let preview = $state<string>();
  let generation = 0;
  onDestroy(() => { generation += 1; });
  $effect(() => {
    const url = file && URL.createObjectURL(file);
    preview = url;
    if (url) return () => URL.revokeObjectURL(url);
  });

  async function choose(event: Event & { currentTarget: HTMLInputElement }) {
    const picked = event.currentTarget.files?.[0];
    if (!picked) return;
    const attempt = ++generation;
    pending = true;
    error = '';
    try {
      const image = await coverImage(picked, ARTWORK_EDGE);
      if (attempt === generation) file = image;
    } catch {
      if (attempt !== generation) return;
      error = 'could not open this image. choose a different photo.';
      file = undefined;
      input.value = '';
    } finally {
      if (attempt === generation) pending = false;
    }
  }
  function clear() {
    generation += 1;
    pending = false;
    file = undefined;
    error = '';
    input.value = '';
  }
  const says = $derived(pending ? 'preparing…' : current || preview ? 'change cover' : 'add a cover');
</script>

<div class="slot">
  <input type="file" hidden aria-label="album cover" accept="image/*,.heic,.heif" bind:this={input} {disabled} onchange={choose} />
  <button type="button" class="cover" class:empty={!preview && !current} {disabled} aria-label={current || preview ? 'change album cover' : 'add an album cover'} onclick={() => input.click()}>
    {#if preview}<img src={preview} alt="selected cover preview" />{:else}{@render current?.()}{/if}
    <span class="says"><Icon name="image" size={15} /><b>{says}</b></span>
  </button>
  {#if preview}<button type="button" class="clear" {disabled} aria-label={current ? 'keep current cover' : 'remove cover'} title={current ? 'keep current cover' : 'remove cover'} onclick={clear}><Icon name="remove" size={16} /></button>{/if}
</div>
{#if error}<p role="alert">{error}</p>{/if}

<style>
  .slot { position: relative; width: 100%; }
  .cover { position: relative; display: block; width: 100%; aspect-ratio: 1; padding: 0; overflow: hidden; border: 0; border-radius: 0.75rem; background: var(--raised); color: inherit; }
  .cover:disabled { opacity: 1; }
  .cover.empty { border: 2px dashed var(--line); background: var(--surface); }
  .cover.empty:hover:not(:disabled) { border-color: var(--accent); }
  img { display: block; width: 100%; height: 100%; object-fit: cover; }
  .says { position: absolute; left: 0.6rem; bottom: 0.6rem; display: inline-flex; align-items: center; gap: 0.35rem; padding: 0.35rem 0.7rem; border-radius: 999px; background: rgb(0 0 0 / 0.55); color: white; font-size: var(--t-12-8); backdrop-filter: blur(8px); }
  .clear { position: absolute; top: 0.5rem; right: 0.5rem; display: grid; place-items: center; width: 2.75rem; height: 2.75rem; border: 0; border-radius: 50%; background: rgb(0 0 0 / 0.55); color: white; backdrop-filter: blur(8px); }
  p { margin: 0.5rem 0 0; color: var(--danger); font-size: var(--t-14); }
</style>
