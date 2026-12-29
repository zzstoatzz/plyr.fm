<script lang="ts">
  import { resolve } from '$app/paths';
  import { onMount, untrack } from 'svelte';
  import { catalogRevision, subscribeCatalogChanges } from '@plyr/next-core/catalog/changes';
  import type { ListSummary, Track } from '@plyr/next-core/api';
  import { api } from '$lib/api';
  import { auth } from '$lib/auth';
  import PagedListing from '$lib/catalog/PagedListing.svelte';
  import TrackRow from '$lib/TrackRow.svelte';
  import Icon from '$lib/ui/Icon.svelte';
  import EveryonesPlaylists from './EveryonesPlaylists.svelte';
  import LoadFailed from '$lib/ui/LoadFailed.svelte';
  import Loading from '$lib/ui/Loading.svelte';
  import SignInPrompt from '$lib/ui/SignInPrompt.svelte';
  import { reads } from '$lib/session-reads';
  import { deviceStore } from '$lib/storage/device-store';
  import PinnedCollection from './PinnedCollection.svelte';
  import PlaylistShelf from './PlaylistShelf.svelte';
  import { onlyYou } from './only-you';
  import PageTitle from '$lib/ui/PageTitle.svelte';

  let { likesOnly = false }: { likesOnly?: boolean } = $props();
  let account = $state.raw(auth.getAuth());
  // what this account wrote elsewhere (a like on now playing, a playlist edited in a sheet) re-reads the lists in place
  let written = $state(0);
  // re-read only when that scope changed, not on every write of this account
  const revision = (scope: 'likes' | 'collections') => { written; return account.did ? catalogRevision(account.did, scope) : 0; };
  let again = $state(0);
  const likedVersion = $derived(revision('likes'));
  const listsVersion = $derived(revision('collections'));

  const heading = $derived(likesOnly ? 'liked tracks' : 'library');

  // only-you playlists come from the account's own spaces, first, before the public ones
  let hidden = $state.raw(onlyYou.snapshot(auth.getAuth().did, auth.getAuth().playlistSpaces));
  onMount(() => {
    const stop = onlyYou.subscribe(() => { hidden = onlyYou.snapshot(auth.getAuth().did, auth.getAuth().playlistSpaces); });
    const off = auth.subscribe(() => { account = auth.getAuth(); hidden = onlyYou.snapshot(account.did, account.playlistSpaces); });
    return () => { stop(); off(); };
  });
  $effect(() => {
    if (!likesOnly && account.did && account.playlistSpaces) void onlyYou.open(account.did);
  });
  $effect(() => {
    const did = account.did;
    if (!did) return;
    return subscribeCatalogChanges(did, () => { written++; });
  });

  // the overview reads whole collections: the pinned tiles count, play and shuffle all of them.
  // they live in the session's reads, so coming back draws them at once and only re-reads once they're old
  type Read<T> = { did: string; items?: T[]; failed?: boolean };
  type Source<T> = { peek: (did: string) => T[] | undefined; load: (did: string) => Promise<T[]> };
  const first = <T>(source: Source<T>): Read<T> => {
    const did = untrack(() => account.did);
    return did ? { did, items: source.peek(did) } : { did: '' };
  };
  let liked = $state.raw<Read<Track>>(first(reads.likes));
  let uploads = $state.raw<Read<Track>>(first(reads.uploads));
  let lists = $state.raw<Read<ListSummary>>(first(reads.playlists));
  // most accounts have no uploads, so the tile's place is only held while they load for one that had some last time
  const uploadsKey = (did: string) => `plyr.has-uploads.${did}`;
  const hadUploads = $derived(!!account.did && deviceStore.read(uploadsKey(account.did)) === '1');
  $effect(() => { if (uploads.did && uploads.items) deviceStore.write(uploadsKey(uploads.did), uploads.items.length ? '1' : ''); });
  const ownUploads = $derived(uploads.did === account.did ? uploads : undefined);
  const shelf = $derived(lists.did === account.did ? [...hidden.data, ...(lists.items ?? [])] : [...hidden.data]);
  function read<T>(did: string, source: Source<T>, set: (value: Read<T>) => void, keep: Read<T>) {
    // a re-read keeps what is drawn until the new copy lands
    const items = keep.did === did ? keep.items : source.peek(did);
    if (keep.did !== did || keep.failed) set({ did, items });
    let live = true;
    source.load(did).then(value => { if (live && value !== items) set({ did, items: value }); }, () => { if (live) set({ did, items, failed: true }); });
    return () => { live = false; };
  }
  $effect(() => {
    const did = account.did;
    if (likesOnly || !did) return;
    likedVersion; again;
    return read(did, reads.likes, value => { liked = value; }, untrack(() => liked));
  });
  $effect(() => {
    const did = account.did;
    if (likesOnly || !did) return;
    return read(did, reads.uploads, value => { uploads = value; }, untrack(() => uploads));
  });
  $effect(() => {
    const did = account.did;
    if (likesOnly || !did) return;
    listsVersion; again;
    return read(did, reads.playlists, value => { lists = value; }, untrack(() => lists));
  });
</script>

<PageTitle name={heading} />
<section class="page-content library" class:overview={!likesOnly}>
  <header>
    <h1>{heading}</h1>
    {#if !likesOnly}
      <span class="links">
        <a class="icon-button queue-link" href={resolve('/(app)/queue')} aria-label="open queue"><Icon name="queue" /></a>
      </span>
    {/if}
  </header>
  {#if !account.ready}
    <Loading label="loading account" inline />
  {:else if !account.did || !account.rpc}
    <SignInPrompt to={`see your ${likesOnly ? 'liked tracks' : 'liked tracks and playlists'}`} />
  {:else if likesOnly}
    {@const did = account.did}
    {#key account.rpc}
      <PagedListing load={cursor => api.actorLikes(did, { limit: 30, cursor })} label="liked tracks"
        empty="no liked tracks yet." version={likedVersion} key={`liked:${did}`}>
        {#snippet items(tracks: Track[])}
          {#each tracks as track (track.id)}<TrackRow {track} collection={tracks} label="liked tracks" />{/each}
        {/snippet}
      </PagedListing>
    {/key}
  {:else}
    {@const did = account.did}
    <div class="pinned">
      <PinnedCollection liked title="liked tracks" href="/liked" tracks={liked.did === did ? liked.items : undefined} failed={liked.did === did && liked.failed && !liked.items} retry={() => { again++; }} />
      {#if ownUploads?.items ? ownUploads.items.length : hadUploads && !ownUploads?.failed}
        <PinnedCollection title="your uploads" href="/portal" tracks={ownUploads?.items} />
      {/if}
      <EveryonesPlaylists />
    </div>
    <h2>playlists {#if lists.did === did && lists.items}<span class="count">{shelf.length}</span>{/if}</h2>
    {#if lists.did === did && lists.failed && !lists.items}<LoadFailed what="your playlists" retry={() => { again++; }} />{/if}
    {#if hidden.error}<p class="state" role="alert">{hidden.error}</p>{/if}
    {#key account.rpc}
      <PlaylistShelf lists={shelf}>
        {#snippet first()}
          <a class="new-card" href={resolve('/(app)/playlist/new')}><span class="plus"><Icon name="add" size={34} /></span><strong>new playlist</strong></a>
        {/snippet}
      </PlaylistShelf>
    {/key}
  {/if}
</section>

<style>
  .library { max-width: 62rem; }
  .overview { max-width: 118rem; margin-inline: 0; }
  header { display: flex; justify-content: space-between; align-items: center; gap: 1rem; }
  .library:not(.overview) header { margin-bottom: 1rem; }
  .links { display: flex; align-items: center; gap: 0.25rem; }
  @media (min-width: 721px) { .queue-link { display: none; } }
  .pinned { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(100%, 26rem), 1fr)); gap: 1rem; margin-top: 1.4rem; }
  h2 { display: flex; align-items: baseline; gap: 0.5rem; font-size: 1.2rem; margin: 2rem 0 0.9rem; }
  .count { color: var(--faint); font-weight: 400; }
  .new-card { display: grid; gap: 0.3rem; color: inherit; }
  .plus { display: grid; place-items: center; aspect-ratio: 1; margin-bottom: 0.35rem; border: 1.5px dashed var(--line); border-radius: 0.6rem; color: var(--faint); }
  @media (hover: hover) { .new-card:hover .plus { color: var(--accent); border-color: var(--accent); } }
  .new-card:focus-visible .plus { outline: 2px solid var(--accent); outline-offset: 2px; }
  @media (max-width: 720px) { .pinned { gap: 0.7rem; } }
</style>
