<script lang="ts">
  import { sayFailure } from '@plyr/next-core/plain-error';
  import { goto, invalidateAll } from '$app/navigation';
  import { page } from '$app/state';
  import { resolve } from '$app/paths';
  import { onMount, tick, untrack } from 'svelte';
  import { playlistIdFromUri, type ListSummary, type Track } from '@plyr/next-core/api';
  import { playlistAddNotice, playlistName, playlistTrackCount, type PlaylistAddStatus } from '@plyr/next-core/collections/playlist-add';
  import { auth } from '$lib/auth';
  import LoadFailed from '$lib/ui/LoadFailed.svelte';
  import Loading from '$lib/ui/Loading.svelte';
  import LoadMore from '$lib/ui/LoadMore.svelte';
  import { ownPlaylists } from './own-playlists';
  import { createPds } from '$lib/pds';
  import { toast } from '$lib/toast.svelte';
  import Artwork from '$lib/ui/Artwork.svelte';
  import Icon from '$lib/ui/Icon.svelte';
  import CollectionJournal from './CollectionJournal.svelte';
  import { collectionJournal } from './CollectionJournal.svelte.ts';
  import { onlyYou, playlistSpace, spacePlaylists } from './only-you';

  let { account, track, done, busy = $bindable(false) }: { account: ReturnType<typeof auth.getAuth>; track: Track; done: () => void; busy?: boolean } = $props();
  const pds = untrack(() => createPds(account));
  let live = false;
  const current = () => live && auth.getAuth().rpc === account.rpc;
  const journal = collectionJournal(pds, current);
  let adding = $state<string>();
  let creating = $state(false);
  let name = $state('');
  let error = $state('');
  let input = $state<HTMLInputElement>();
  const blocked = $derived(journal.view.loading || !!journal.view.error || journal.view.operations.some(operation => !operation.archived));
  // The account's playlists live for the session: the picker opens on them, and its own adds and creates update them in place.
  const did = untrack(() => account.did);
  let lists = $state.raw(ownPlaylists.snapshot(did));
  // only-you playlists first; an only-you track can only go into one of those
  const allowed = untrack(() => account.playlistSpaces);
  let hidden = $state.raw(onlyYou.snapshot(did, allowed));
  const closedTrack = untrack(() => track.record.uri.includes('/space/'));
  const shown = $derived([...hidden.data, ...(closedTrack ? [] : lists.data)]);
  onMount(() => {
    live = true;
    void journal.refresh();
    const stop = ownPlaylists.subscribe(() => { lists = ownPlaylists.snapshot(did); });
    const stopHidden = onlyYou.subscribe(() => { hidden = onlyYou.snapshot(did, allowed); });
    if (did) ownPlaylists.open(did);
    if (did && allowed) void onlyYou.open(did);
    lists = ownPlaylists.snapshot(did);
    return () => { live = false; stop(); stopHidden(); };
  });

  function announce(label: string, status: PlaylistAddStatus, id: string, created = false) {
    const notice = playlistAddNotice(label, status, created);
    const open = { label: 'open', run: () => void goto(resolve('/(app)/playlist/[id]', { id })) };
    toast.add(notice.message, notice.tone, notice.tone === 'error' ? 4000 : 5000, notice.tone === 'error' ? undefined : open);
    done();
  }

  /** The playlist added to may be the page underneath. */
  function showOnPage(id: string) { if (page.params.id === id && page.route.id?.includes('/playlist/')) void invalidateAll(); }

  async function add(list: ListSummary) {
    if (!current() || busy) return;
    busy = true;
    adding = list.id;
    error = '';
    try {
      if (spacePlaylists.isOnlyYou(list)) {
        const added = await playlistSpace(account).add(list.record.rkey, track);
        if (did && added === 'saved') void onlyYou.open(did, true);
        if (added === 'saved') showOnPage(list.id);
        if (current()) announce(playlistName(list), added === 'present' ? 'present' : 'indexed', list.id);
        return;
      }
      const status = await pds.addToPlaylist(list.record.uri, track);
      if (did && (status === 'indexed' || status === 'pending')) ownPlaylists.added(did, list.record.uri, track);
      if (status === 'indexed') showOnPage(list.id);
      if (current()) announce(playlistName(list), status, list.id);
    } catch (failure) {
      if (current()) error = sayFailure(failure, 'could not add this track. try again.');
    } finally { if (current()) { busy = false; adding = undefined; } }
  }

  async function startCreate() {
    creating = true;
    error = '';
    await tick();
    input?.focus();
  }

  async function create(event: SubmitEvent) {
    event.preventDefault();
    const label = name.trim();
    if (!current() || busy || blocked || !label) return;
    busy = true;
    error = '';
    try {
      const result = await pds.createPlaylist(label, track);
      const made = () => { if (did && (result.status === 'indexed' || result.status === 'pending')) ownPlaylists.created(did, result.uri, label, track); };
      made();
      if (!current()) return;
      await journal.refresh();
      if (!current()) return;
      if (result.status !== 'indexed') return;
      const accepted = journal.view.operations.find(operation => operation.uri === result.uri && operation.cid);
      if (accepted) await pds.dismissCreate(accepted).catch(() => {});
      // Dismissing settles the record once more, which counts as a change; this one is already in the list.
      made();
      if (current()) announce(label, 'indexed', playlistIdFromUri(result.uri), true);
    } catch (failure) {
      if (!current()) return;
      // Keep the name so a retry is one tap.
      error = sayFailure(failure, 'could not create this playlist. try again.');
      await journal.refresh();
    } finally { if (current()) busy = false; }
  }
</script>

<div class="picker">
  {#if creating}
    <form class="create" onsubmit={create}>
      <input bind:this={input} bind:value={name} aria-label="playlist name" placeholder="playlist name" maxlength="64" required disabled={busy} autocomplete="off"
        onkeydown={event => { if (event.key === 'Escape' && !busy && !name) { event.preventDefault(); creating = false; } }} />
      <button type="submit" class="go" disabled={busy || blocked || !name.trim()}>{busy && !adding ? 'creating…' : 'create & add'}</button>
    </form>
  {:else}
    <button type="button" class="row new" disabled={busy || blocked} onclick={startCreate}>
      <span class="thumb"><Icon name="add" size={20} /></span><span class="name">new playlist</span>
    </button>
  {/if}
  {#if !journal.view.loading && (journal.view.error || journal.view.operations.length)}
    <div class="journal"><CollectionJournal {...journal.view} {pds} refresh={journal.refresh} /></div>
  {/if}
  {#if error}<p class="error" role="alert">{error}</p>{/if}
  <hr>
  <div class="lists">
    {#if shown.length}
      <ul aria-label="your playlists">
        {#each shown as list (list.id)}
          <li>
            <button type="button" class="row" disabled={busy} aria-busy={adding === list.id} aria-label={`${playlistName(list)}, ${playlistTrackCount(list)}`} onclick={() => add(list)}>
              <span class="thumb"><Artwork src={list.media?.artwork?.url} fallbackIcon="music" /></span>
              <span class="name"><span class="truncate">{#if spacePlaylists.isOnlyYou(list)}<span class="lock" role="img" aria-label="only you"><Icon name="lock" size={13} /></span>{/if}{playlistName(list)}</span><small>{playlistTrackCount(list)}</small></span>
              {#if adding === list.id}<span class="spin" aria-hidden="true"></span>{:else}<Icon name="add" size={18} />{/if}
            </button>
          </li>
        {/each}
      </ul>
    {/if}
    {#if closedTrack}
      {#if !allowed}<p class="state">only-you tracks go in playlists only you can see. sign in again to make one.</p>
      {:else if !hidden.data.length && !hidden.loading}<p class="state">only-you tracks go in playlists only you can see. make one from your library.</p>{/if}
    {:else if lists.data.length}
      <LoadMore cursor={lists.cursor} loading={lists.loading} error={lists.error} label="playlists" load={() => did && ownPlaylists.more(did)} retry={() => did && ownPlaylists.retry(did)} />
    {:else if lists.error}
      <LoadFailed message={lists.error} retry={() => { if (did) ownPlaylists.retry(did); }} />
    {:else if lists.loading}
      <Loading label="loading your playlists" inline />
    {:else}
      <p class="state">no playlists yet. start one above.</p>
    {/if}
  </div>
</div>

<style>
  .lock { display: inline-flex; vertical-align: -0.1em; margin-right: 0.3rem; color: var(--faint); }
  .picker { display: flex; flex-direction: column; min-height: 0; flex: 1; }
  .lists { overflow-y: auto; min-height: 0; flex: 1; overscroll-behavior: contain; }
  .lists :global(.state), .lists :global(.text-button), .lists :global(.more), .journal, .error { margin-inline: 1.25rem; }
  ul { list-style: none; margin: 0; padding: 0; }
  hr { border: 0; border-top: 1px solid var(--line); margin: 0.3rem 1.25rem; }
  .row { display: flex; align-items: center; gap: 0.8rem; width: 100%; min-height: 3.6rem; padding: 0.45rem 1.25rem; border: 0; background: none; color: var(--faint); text-align: start; }
  .row:hover:not(:disabled) { background: var(--hover); }
  .row:disabled { opacity: 0.6; }
  .thumb { width: 2.75rem; height: 2.75rem; flex: none; border-radius: 0.45rem; overflow: hidden; display: grid; place-items: center; background: var(--raised); }
  .name { flex: 1; min-width: 0; display: grid; color: var(--text); }
  small { color: var(--faint); font-size: var(--t-12-8); }
  .new .thumb { background: color-mix(in srgb, var(--accent) 16%, transparent); color: var(--accent); }
  .new .name { color: var(--accent); font-weight: 620; }
  .create { display: flex; gap: 0.5rem; padding: 0.45rem 1.25rem; }
  .create input { flex: 1; min-width: 0; height: 2.75rem; padding: 0 0.75rem; border: 1px solid var(--accent); border-radius: 0.6rem; background: var(--bg); }
  .go { flex: none; height: 2.75rem; padding: 0 0.95rem; border: 0; border-radius: 0.6rem; background: var(--accent); color: var(--on-accent); font-weight: 650; white-space: nowrap; }
  .error { color: var(--text); font-size: var(--t-14); padding: 0.3rem 0; }
</style>
