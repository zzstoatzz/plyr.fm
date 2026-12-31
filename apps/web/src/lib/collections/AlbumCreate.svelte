<script lang="ts">
  import { sayFailure } from '@plyr/next-core/plain-error';
  import { goto } from '$app/navigation';
  import { onMount, untrack } from 'svelte';
  import { albumIdFromUri, type Track } from '@plyr/next-core/api';
  import { moveItem } from '@plyr/next-core/behaviors/reorder';
  import { auth } from '$lib/auth';
  import EditorPanel from '$lib/catalog/EditorPanel.svelte';
  import { createPds } from '$lib/pds';
  import AlbumCoverPicker from './AlbumCoverPicker.svelte';
  import AlbumTrackPicker from './AlbumTrackPicker.svelte';
  import CollectionJournal from './CollectionJournal.svelte';
  import { collectionJournal } from './CollectionJournal.svelte.ts';
  import CollectionRows from './CollectionRows.svelte';

  let { account, back }: { account: ReturnType<typeof auth.getAuth> & { did: string }; back?: () => void } = $props();
  const pds = untrack(() => createPds(account));
  const organization = untrack(() => pds.albumOrganization());
  let live = false;
  const current = () => live && auth.getAuth().rpc === account.rpc;
  const journal = collectionJournal(pds, current);
  let name = $state('');
  let artwork = $state<File>();
  let imagePending = $state(false);
  let entries = $state.raw<Track[]>([]);
  let selected = $derived(new Set(entries.map(track => track.record.uri)));
  const rows = $derived(entries.map(track => ({ key: track.record.uri, track })));
  let error = $state('');
  let busy = $state(false);
  let blocked = $derived(busy || journal.view.loading || !!journal.view.error || journal.view.operations.some(operation => !operation.archived));

  onMount(() => {
    live = true;
    void journal.refresh();
    return () => { live = false; };
  });

  async function create(event: SubmitEvent) {
    event.preventDefault();
    if (blocked || imagePending || !name.trim() || !entries.length || !current()) return;
    busy = true;
    error = '';
    try {
      const result = await organization.create(name, entries, artwork);
      if (!current()) return;
      await journal.refresh();
      if (result.status === 'indexed' && current()) {
        const accepted = journal.view.operations.find(operation => operation.uri === result.uri && operation.cid);
        if (accepted) await pds.dismissCreate(accepted).catch(() => {});
        if (current()) await goto('/album/' + albumIdFromUri(result.uri));
      }
    } catch (failure) {
      if (current()) error = sayFailure(failure, 'could not create this album.');
      await journal.refresh();
    } finally { if (current()) busy = false; }
  }
</script>

<EditorPanel title="new album" close="/portal" {busy}>
  <CollectionJournal {...journal.view} pds={pds} refresh={journal.refresh} />
  <form onsubmit={create}>
    <label>album name <input bind:value={name} required maxlength="64" disabled={blocked} /></label>
    <div class="cover"><AlbumCoverPicker bind:file={artwork} bind:pending={imagePending} disabled={blocked} /></div>
    {#if entries.length}
      <CollectionRows rows={rows} name={name.trim() || 'new album'} numbered edit={{
        move: (from, to) => { entries = moveItem(entries, from, to); },
        remove: index => { entries = entries.filter((_, position) => position !== index); }, locked: blocked }} />
    {/if}
    {#if error}<p role="alert">{error}</p>{/if}
    <div class="editor-actions">
      <button type="submit" class="text-button editor-save" disabled={blocked || imagePending || !name.trim() || !entries.length}>
        {busy ? 'creating…' : 'make the album'}
      </button>
      {#if back}<button type="button" class="text-button" onclick={back} disabled={busy}>upload files instead</button>{/if}
    </div>
  </form>
  <AlbumTrackPicker did={account.did} {selected} disabled={blocked || entries.length >= 500} add={track => { entries = [...entries, track]; }} />
</EditorPanel>

<style>
  .cover { width: 10rem; }
</style>
