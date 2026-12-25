<script lang="ts">
  import { sayFailure } from '@plyr/next-core/plain-error';
  import { goto } from '$app/navigation';
  import { onMount, tick, untrack } from 'svelte';
  import { trackIdFromUri, type AwaitStatus, type ListDetail, type Track } from '@plyr/next-core/api';
  import type { AlbumEntry } from '@plyr/next-core/collections/album-membership';
  import { draftChanged } from '@plyr/next-core/collections/collection-draft';
  import { CollectionOrderConflict, CollectionOrderUnconfirmed, type CollectionRevision } from '@plyr/next-core/collections/collection-order';
  import { api } from '$lib/api';
  import { auth } from '$lib/auth';
  import { createPds } from '$lib/pds';
  import { toast } from '$lib/toast.svelte';
  import LeaveGuard from '$lib/ui/LeaveGuard.svelte';
  import Loading from '$lib/ui/Loading.svelte';
  import AlbumCoverPicker from './AlbumCoverPicker.svelte';
  import AlbumTrackPicker from './AlbumTrackPicker.svelte';
  import OrderRows from './OrderRows.svelte';

  let { account, list, close, saved }: {
    account: ReturnType<typeof auth.getAuth>;
    list: ListDetail;
    close: () => void;
    saved: (revision: CollectionRevision, status: AwaitStatus, tracks: Track[]) => void;
  } = $props();

  const pds = untrack(() => createPds(account));
  const ordering = untrack(() => pds.collectionOrder(list.object));
  let live = false;
  let guard: LeaveGuard;
  let reader: AbortController | undefined;
  let revision = $state.raw<CollectionRevision>();
  let known = $state.raw<Track[]>([]);
  let entries = $state.raw<AlbumEntry[]>([]);
  let name = $state('');
  let artwork = $state<File>();
  let imagePending = $state(false);
  let loading = $state(true);
  let busy = $state(false);
  let conflict = $state(false);
  let confirming = $state(false);
  let error = $state('');
  let deleted = $state(false);
  let notice = $state<HTMLParagraphElement>();
  let deleteButton = $state<HTMLButtonElement>();
  let cancelDeleteButton = $state<HTMLButtonElement>();
  const current = () => live && auth.getAuth().rpc === account.rpc;
  const selected = $derived(new Set(entries.flatMap(entry => {
    if (typeof entry !== 'number') return [entry.record.uri];
    const subject = revision?.value.items[entry]?.subject;
    return subject ? [subject.uri] : [];
  })));
  const trackVersions = $derived(new Map(known.map(track => [track.record.uri + '\0' + track.record.cid, track])));
  const rows = $derived(entries.map(entry => {
    if (typeof entry !== 'number') return { key: entry.record.uri, title: entry.metadata.title };
    const subject = revision?.value.items[entry]?.subject;
    const track = subject && trackVersions.get(subject.uri + '\0' + subject.cid);
    return { key: entry, title: track?.metadata.title || `unavailable track ${entry + 1}` };
  }));
  const changed = $derived(!!revision && draftChanged({ name, entries, cover: !!artwork },
    { name: typeof revision.value.name === 'string' ? revision.value.name : '', count: revision.value.items.length }));

  onMount(() => {
    live = true;
    void load();
    return () => { live = false; reader?.abort(); };
  });

  async function load() {
    loading = true;
    artwork = undefined;
    imagePending = false;
    reader?.abort();
    const request = reader = new AbortController();
    error = '';
    try {
      const record = await ordering.read(list.record.uri);
      if (!current() || reader !== request) return;
      const displayed = list.members.flatMap(member => member.track ? [member.track] : []);
      const knownVersions = new Set(displayed.map(track => track.record.uri + '\0' + track.record.cid));
      const missing = [...new Set(record.value.items.flatMap(({ subject }) => knownVersions.has(subject.uri + '\0' + subject.cid) ? [] : [subject.uri]))];
      const resolved: Track[] = [];
      for (let offset = 0; offset < missing.length; offset += 100) {
        const result = await api.resolveTracks(missing.slice(offset, offset + 100).map(trackIdFromUri), request.signal).catch(() => undefined);
        if (!current() || request.signal.aborted) return;
        if (result) resolved.push(...result.data);
      }
      if (!current() || reader !== request) return;
      known = [...displayed, ...resolved];
      revision = record;
      entries = record.value.items.map((_, index) => index);
      name = typeof record.value.name === 'string' ? record.value.name : '';
      conflict = confirming = false;
    } catch (failure) {
      if (current() && reader === request) error = sayFailure(failure, 'could not load this collection.');
    } finally {
      if (current() && reader === request) loading = false;
    }
  }

  function move(from: number, to: number) {
    const next = [...entries];
    [next[from], next[to]] = [next[to], next[from]];
    entries = next;
  }

  async function save(event: SubmitEvent) {
    event.preventDefault();
    if (!revision || !changed || busy || imagePending || conflict || confirming || !name.trim() || !current()) return;
    busy = true;
    error = '';
    try {
      const currentRevision = revision;
      const result = list.object === 'album' ? await pds.albumOrganization().save(currentRevision, entries, name.trim(), artwork) :
        await ordering.write(currentRevision, entries.flatMap(entry => typeof entry === 'number' ? [currentRevision.value.items[entry]] : []), name.trim());
      if (!current()) return;
      const additions = entries.filter((entry): entry is Track => typeof entry !== 'number');
      saved(result.revision, result.status, [...known, ...additions]);
    } catch (failure) {
      if (!live && auth.getAuth().rpc === account.rpc) toast.error(sayFailure(failure, `could not save your ${list.object}.`));
      if (!current()) return;
      conflict = failure instanceof CollectionOrderConflict || failure instanceof CollectionOrderUnconfirmed;
      error = sayFailure(failure, 'could not save this collection.');
      if (conflict) { await tick(); if (current()) notice?.focus(); }
    } finally { if (current()) busy = false; }
  }

  async function confirmDeletion(show: boolean) {
    confirming = show;
    await tick();
    if (current()) (show ? cancelDeleteButton : deleteButton)?.focus();
  }

  async function deleteCollection() {
    if (!revision || busy || !confirming || !current()) return;
    busy = true;
    error = '';
    try {
      const status = await pds.deleteCollection(list.record.uri, list.object, revision.cid);
      if (!current()) return;
      deleted = true;
      if (status === 'deleted' || status === 'absent') await goto('/library', { replaceState: true });
    } catch (failure) {
      if (!current()) return;
      conflict = failure instanceof CollectionOrderConflict;
      error = failure instanceof CollectionOrderConflict ? failure.message : 'could not confirm deletion. try again.';
      if (conflict) { confirming = false; await tick(); if (current()) notice?.focus(); }
    } finally { if (current()) busy = false; }
  }
</script>

<LeaveGuard bind:this={guard} when={changed && !busy && !deleted} />
<section class="editing" aria-labelledby="edit-collection">
  {#if loading}
    <h2 id="edit-collection">edit {list.object}</h2>
    <Loading label={`loading ${list.object}`} inline />
    <button type="button" class="text-button" onclick={close}>cancel</button>
  {:else if deleted}
    <h2 id="edit-collection">edit {list.object}</h2>
    <p role="status">{list.object} deleted. the catalog is catching up.</p>
    <a class="text-button" href="/library">back to library</a>
  {:else if !revision}
    <h2 id="edit-collection">edit {list.object}</h2>
    <p role="alert">{error}</p>
    <div class="actions">
      <button type="button" class="text-button" onclick={load}>retry loading {list.object}</button>
      <button type="button" class="text-button" onclick={close}>cancel</button>
    </div>
  {:else}
    <form onsubmit={save}>
      <header>
        <button type="button" class="text-button" disabled={busy} onclick={() => guard.ask(close)}>cancel</button>
        <h2 id="edit-collection">edit {list.object}</h2>
        <button type="submit" class="text-button save" disabled={busy || imagePending || conflict || confirming || !changed || !name.trim()}>{busy && !confirming ? 'saving…' : 'save'}</button>
      </header>
      {#if error}<p role="alert" tabindex="-1" bind:this={notice}>{error}</p>{/if}
      {#if conflict}<button type="button" class="text-button" onclick={load}>{changed ? 'discard draft and reload' : 'reload latest ' + list.object}</button>{/if}
      <div class="identity">
        {#if list.object === 'album'}
          <AlbumCoverPicker bind:file={artwork} bind:pending={imagePending} disabled={busy || conflict || confirming} editing />
        {/if}
        <label>{list.object} name <input bind:value={name} maxlength="64" required disabled={busy || confirming} /></label>
      </div>
      <h3>tracks · {entries.length}</h3>
      <OrderRows {rows} {move} remove={index => { entries = entries.filter((_, position) => position !== index); }} disabled={busy || conflict || confirming} />
    </form>
    {#if list.object === 'album' && account.did}
      <AlbumTrackPicker did={account.did} {selected} disabled={busy || conflict || confirming || entries.length >= 500} add={track => { entries = [...entries, track]; }} />
    {/if}
    <div class="danger">
      {#if confirming}
        <p>delete this {list.object}? {list.object === 'album' ? 'its tracks stay published.' : 'the tracks in it stay where they are.'}</p>
        <div class="actions">
          <button type="button" class="text-button delete" disabled={busy} onclick={deleteCollection}>{busy ? 'deleting…' : 'delete it'}</button>
          <button type="button" class="text-button" bind:this={cancelDeleteButton} disabled={busy} onclick={() => confirmDeletion(false)}>keep {list.object}</button>
        </div>
      {:else}
        <button type="button" class="text-button delete" bind:this={deleteButton} disabled={busy || conflict} onclick={() => confirmDeletion(true)}>delete {list.object}</button>
      {/if}
    </div>
  {/if}
</section>

<style>
  .editing { padding: 1rem; margin-bottom: 1rem; border: 1px solid var(--line); border-radius: 0.75rem; background: var(--surface); }
  form, label { display: grid; gap: 0.55rem; }
  header { display: grid; grid-template-columns: 1fr auto 1fr; align-items: center; gap: 0.5rem; margin: -0.25rem 0 0.5rem; }
  header h2 { margin: 0; font-size: var(--t-16-8); }
  header .save { justify-self: end; }
  header > :first-child { justify-self: start; }
  .identity { display: flex; gap: 1rem; align-items: end; flex-wrap: wrap; }
  .identity label { flex: 1 1 14rem; }
  h3 { margin: 0.75rem 0 0; font-size: var(--t-13-6); color: var(--muted); }
  .danger { margin-top: 1.25rem; padding-top: 0.75rem; border-top: 1px solid var(--line); display: grid; gap: 0.5rem; justify-items: center; text-align: center; }
  .delete { color: var(--danger); }
  input { width: 100%; padding: 0.55rem; border: 1px solid var(--line); border-radius: 0.45rem; background: var(--bg); }
  .actions { display: flex; flex-wrap: wrap; gap: 0.4rem; }
  .save { color: var(--on-accent); background: var(--accent); padding-inline: 0.85rem; }
  .save:hover { background: var(--accent); filter: brightness(1.1); }
</style>
