<script lang="ts">
  import { onMount, tick, untrack } from 'svelte';
  import type { Artist, ListSummary, Track } from '@plyr/next-core/api';
  import { pathPart } from '@plyr/next-core/site-paths';
  import { trackCover } from '@plyr/next-core/artwork';
  import { accessLabel } from '@plyr/next-core/access/label';
  import { catalogRevision, subscribeCatalogChanges } from '@plyr/next-core/catalog/changes';
  import { accessGroup, catalogDuration, facets, filterAlbums, filterTracks, matchRange, onlyYouAlbums, type AccessGroup, type OnlyYouAlbum, type OwnedSort } from '@plyr/next-core/catalog/owned';
  import { wallAlbum } from '@plyr/next-core/catalog/wall';
  import { isPrivateTrack } from '@plyr/next-core/track-access';
  import { drawPrivateCovers, keepPrivateCovers } from '@plyr/next-core/publishing/private-music';
  import { artistOffers, storeName, supportLink } from '@plyr/next-core/selling';
  import { auth } from '$lib/auth';
  import { authConfig } from '$lib/auth-config';
  import CollectionArtwork from '$lib/collections/CollectionArtwork.svelte';
  import Artwork from '$lib/ui/Artwork.svelte';
  import Icon, { type IconName } from '$lib/ui/Icon.svelte';
  import LoadFailed from '$lib/ui/LoadFailed.svelte';
  import Loading from '$lib/ui/Loading.svelte';
  import PdsAudioCard from '$lib/account/PdsAudioCard.svelte';
  import AccountMenu from '$lib/account/AccountMenu.svelte';
  import Sheet from '$lib/ui/Sheet.svelte';
  import HoldYouHint from '$lib/account/HoldYouHint.svelte';
  import { loadAlbums, loadPrivateTracks, loadProfile, loadTracks, portalFor } from './portal';
  import CoverWall from './CoverWall.svelte';
  import { notifications } from '$lib/notifications.svelte';
  import { shareLink } from '$lib/share';

  type Account = ReturnType<typeof auth.getAuth> & { did: string };
  let { account }: { account: Account } = $props();
  let accounts = $state<Sheet>();

  const did = untrack(() => account.did);
  const cached = untrack(() => portalFor(account));
  let profile = $state.raw<Artist | null | undefined>(cached.profile);
  let tracks = $state.raw<Track[] | undefined>(cached.tracks);
  let privateTracks = $state.raw<Track[]>(cached.privateTracks);
  let albums = $state.raw<ListSummary[] | undefined>(cached.albums);
  let tab = $state(cached.tab);
  let query = $state(cached.filter.query);
  let sort = $state<OwnedSort>(cached.filter.sort);
  let access = $state<AccessGroup | undefined>(cached.filter.access);
  let album = $state(cached.filter.album ?? '');
  let tag = $state(cached.filter.tag ?? '');
  let profileError = $state(false);
  let catalogError = $state(false);
  let albumsError = $state(false);
  let privateSettled = $state(untrack(() => cached.tracks !== undefined));
  let privateError = $state(false);
  let loading = $state(false);
  let search: HTMLInputElement;
  let tracksTab: HTMLButtonElement;
  let albumFilter = $state<HTMLSelectElement>();
  let albumsTab: HTMLButtonElement;
  let bare = $state(false);
  let live = false;

  const label = (track: Track) => accessLabel(track, authConfig.AUDIO_SPACE_TYPE);
  const name = $derived(profile?.display_name || account.handle || 'your uploads');
  const publicPath = $derived('/u/' + pathPart(account.handle || did));
  // private tracks come from your own PDS; wait for them so an all-private catalog never reads as empty
  const everything = $derived(tracks && privateSettled ? [...tracks, ...privateTracks] : undefined);
  const found = $derived(everything ? filterTracks(everything, { query, sort, access, album: album || undefined, tag: tag || undefined }, label).filter(track => !bare || !trackCover(track)) : []);
  const coverless = $derived(everything?.filter(track => !trackCover(track)).length ?? 0);
  const foundAlbums = $derived(albums ? filterAlbums(albums, query) : []);
  const ownAlbums = $derived(albums && everything ? onlyYouAlbums(everything, albums, query) : []);
  const albumCount = $derived(albums && everything ? albums.length + onlyYouAlbums(everything, albums).length : albums?.length);
  const options = $derived(facets(everything ?? [], label));
  const filtered = $derived(!!(query.trim() || access || album || tag || bare));
  const totals = $derived(everything && {
    plays: everything.reduce((sum, track) => sum + (isPrivateTrack(track) ? 0 : track.metrics.play_count), 0),
    seconds: everything.reduce((sum, track) => sum + (track.metadata.duration_seconds ?? 0), 0)
  });
  const support = $derived(supportLink(profile ?? undefined));
  const offers = $derived(artistOffers(profile ?? undefined).length);
  const paidStatus = $derived([support && storeName(support), offers && `${offers} buy ${offers === 1 ? 'link' : 'links'}`].filter(Boolean).join(' · '));

  $effect(() => {
    cached.tab = tab;
    cached.filter = { query, sort, access, album: album || undefined, tag: tag || undefined };
  });

  // a filter left over from before an album or tag went away would hide everything with no visible way back
  $effect(() => {
    if (!everything) return;
    if (album && !options.albums.some(option => option.name === album)) album = '';
    if (tag && !options.tags.some(option => option.name === tag)) tag = '';
  });

  let generation = 0;
  let seen = '';
  const revision = () => (['tracks', 'collections', 'profile'] as const).map(scope => catalogRevision(did, scope)).join('|');

  async function load() {
    const request = ++generation;
    seen = revision();
    // only the newest load may write, so a slow older one can't bring back a track you just deleted
    const current = () => live && request === generation && auth.getAuth().rpc === account.rpc;
    loading = true;
    await Promise.all([
      loadProfile(did).then(value => { if (current()) { profile = cached.profile = value; profileError = false; } }, () => { if (current()) profileError = true; }),
      loadTracks(did).then(value => { if (current()) { tracks = cached.tracks = value; catalogError = false; } }, () => { if (current()) catalogError = true; }),
      loadAlbums(did).then(value => { if (current()) { albums = cached.albums = value; albumsError = false; } }, () => { if (current()) albumsError = true; }),
      loadPrivateTracks(account, some => { if (current()) privateTracks = cached.privateTracks = drawPrivateCovers(privateTracks, some); }).then(({ tracks: value, covered }) => {
        if (!current()) return;
        privateTracks = cached.privateTracks = keepPrivateCovers(value, privateTracks);
        privateError = false;
        privateSettled = true;
        void covered.then(withCovers => { if (current()) privateTracks = cached.privateTracks = drawPrivateCovers(privateTracks, withCovers); });
      }, () => { if (current()) { privateError = true; privateSettled = true; } })
    ]);
    if (current()) loading = false;
  }

  onMount(() => {
    live = true;
    void load();
    const stop = subscribeCatalogChanges(did, () => { if (revision() !== seen) void load(); });
    return () => { live = false; stop(); };
  });

  async function selectTab(next: typeof tab, focus = false) {
    tab = next;
    await tick();
    if (focus) (next === 'tracks' ? tracksTab : albumsTab)?.focus();
  }

  function tabKey(event: KeyboardEvent) {
    const next = event.key === 'Home' ? 'tracks' : event.key === 'End' ? 'albums'
      : event.key === 'ArrowRight' || event.key === 'ArrowLeft' ? (tab === 'tracks' ? 'albums' : 'tracks') : undefined;
    if (!next) return;
    event.preventDefault();
    void selectTab(next, true);
  }

  function shortcut(event: KeyboardEvent) {
    if (event.key !== '/' || event.defaultPrevented || event.metaKey || event.ctrlKey || event.altKey) return;
    if (event.target instanceof Element && event.target.closest('input, select, textarea, [contenteditable]:not([contenteditable=false])')) return;
    if (document.querySelector('dialog[open]')) return;
    event.preventDefault();
    search?.focus();
  }

  function clearFilters() {
    query = ''; access = undefined; album = ''; tag = ''; bare = false;
    search?.focus();
  }

  const albumHref = (name: string) => { const list = wallAlbum(name, albums); return list && `/album/${list.id}`; };
  /** an only-you album has no page of its own: it opens as its tracks */
  async function openAlbum(name: string) {
    clearFilters();
    album = name;
    await selectTab('tracks', true);
    // on a phone the album filter sits off screen, and it's what says these are one album's tracks
    albumFilter?.scrollIntoView({ block: 'nearest', inline: 'center' });
  }

  const share = () => shareLink(name, publicPath);

  function parts(text: string) {
    const range = matchRange(text, query);
    return range ? [text.slice(0, range[0]), text.slice(range[0], range[1]), text.slice(range[1])] : [text, '', ''];
  }

  const shortLabel = (track: Track) => label(track) === 'anyone with the link' ? 'with the link' : label(track);
  function badge(track: Track): { icon: IconName; label: string } | undefined {
    const group = accessGroup(label(track));
    return group === 'everyone' ? undefined : { icon: group === 'link' ? 'link' : 'lock', label: shortLabel(track) };
  }
  const count = (n: number, word: string) => `${n.toLocaleString()} ${n === 1 ? word : word + 's'}`;
</script>

<svelte:window onkeydown={shortcut} />

{#snippet marked(text: string)}{@const [before, hit, after] = parts(text)}{before}{#if hit}<mark>{hit}</mark>{/if}{after}{/snippet}

{#snippet ownAlbum(own: OnlyYouAlbum)}
  <li><button type="button" onclick={() => openAlbum(own.name)}>
    <span class="thumb"><Artwork src={own.cover} /></span>
    <span class="names"><b>{@render marked(own.name)}</b><small>{count(own.count, 'track')} · only you</small></span>
    <Icon name="chevron" size={18} />
  </button></li>
{/snippet}

<div class="portal">
  <header class="head">
    <a class="avatar" href={publicPath} aria-label={`${name}, view your page`}><Artwork src={profile?.avatar_url ?? undefined} eager fallbackIcon="user" /></a>
    <div class="who">
      <h1><button type="button" class="name" aria-haspopup="dialog" aria-label={`${name}, your accounts`} onclick={() => accounts?.show()}>{name}&nbsp;<Icon name="down" size={20} /></button></h1>
      <p class="subtle">{#if account.handle}<span>@{account.handle}</span>{' '}<span aria-hidden="true">·</span>{' '}{/if}<a href={publicPath}>view your page</a></p>
    </div>
    <a class="edit-profile" href="/edit-profile"><Icon name="edit" size={15} />edit profile</a>
    <div class="head-links">
      <a class="head-settings bell" href="/notifications" aria-label={notifications.unread ? 'notifications, something new' : 'notifications'}><Icon name="bell" size={21} />{#if notifications.unread}<i class="new" aria-hidden="true"></i>{/if}</a>
      <a class="head-settings" href="/settings" aria-label="settings"><Icon name="settings" size={21} /></a>
    </div>
  </header>
  {#if totals && everything}
    <p class="numbers">
      <span><b>{totals.plays.toLocaleString()}</b> plays</span>
      <span><b>{everything.length.toLocaleString()}</b> {everything.length === 1 ? 'track' : 'tracks'}</span>
      {#if albumCount !== undefined}<span><b>{albumCount.toLocaleString()}</b> {albumCount === 1 ? 'album' : 'albums'}</span>{/if}
      <span><b>{catalogDuration(totals.seconds)}</b> of audio</span>
    </p>
  {/if}
  <HoldYouHint />

  <nav class="actions" aria-label="your tools">
    <a class="action primary" href="/upload"><Icon name="upload" size={20} /><span>upload</span></a>
    <a class="action" href="/get-paid" aria-label={`get paid${paidStatus ? ', ' + paidStatus : ', not set up yet'}`}>
      <Icon name="coin" size={20} /><span>get paid</span>
      {#if paidStatus}<small class="status"><i class="dot" aria-hidden="true"></i><span class="long">{paidStatus}</span></small>{/if}
    </a>
    <button class="action" type="button" onclick={share}><Icon name="share" size={20} /><span>share</span></button>
  </nav>
  <PdsAudioCard />
  {#if profileError}
    <LoadFailed what="your profile" retry={load} busy={loading} />
  {/if}

  <div class="body">
    <section class="stuff" aria-label="your uploads">
      <div class="tools">
      <div class="search-row">
        <label class="search" class:active={filtered}>
          <Icon name="search" size={18} />
          <input bind:this={search} type="search" placeholder="search your tracks and albums" aria-label="search your tracks and albums" bind:value={query} autocomplete="off" />
          {#if query}<button class="clear" type="button" aria-label="clear search" onclick={() => { query = ''; search.focus(); }}><Icon name="remove" size={16} /></button>
          {:else}<kbd class="key" aria-hidden="true">/</kbd>{/if}
        </label>
      </div>

      <div class="filters">
        <div class="tabs" role="tablist" aria-label="your catalog">
          <button id="creator-tracks-tab" bind:this={tracksTab} role="tab" aria-selected={tab === 'tracks'} aria-controls="creator-tracks" tabindex={tab === 'tracks' ? 0 : -1} onclick={() => selectTab('tracks')} onkeydown={tabKey}>tracks{#if everything}<span class="n">{' · '}{everything.length}</span>{/if}</button>
          <button id="creator-albums-tab" bind:this={albumsTab} role="tab" aria-selected={tab === 'albums'} aria-controls="creator-albums" tabindex={tab === 'albums' ? 0 : -1} onclick={() => selectTab('albums')} onkeydown={tabKey}>albums{#if albumCount !== undefined}<span class="n">{' · '}{albumCount}</span>{/if}</button>
        </div>
        {#if tab === 'tracks'}
          {#if options.access.length > 1}
            {#each options.access as group (group.value)}
              <button type="button" class="chip" aria-pressed={access === group.value} onclick={() => { access = access === group.value ? undefined : group.value; }}>
                <Icon name={group.value === 'everyone' ? 'globe' : group.value === 'link' ? 'link' : 'lock'} size={14} />{group.label}
              </button>
            {/each}
          {/if}
          {#if options.albums.length}
            <select class="chip" class:on={album} bind:this={albumFilter} aria-label="filter by album" bind:value={album}>
              <option value="">album</option>
              {#each options.albums as option (option.name)}<option value={option.name}>{option.name}</option>{/each}
            </select>
          {/if}
          {#if options.tags.length}
            <select class="chip" class:on={tag} aria-label="filter by tag" bind:value={tag}>
              <option value="">tag</option>
              {#each options.tags as option (option.name)}<option value={option.name}>{option.name}</option>{/each}
            </select>
          {/if}
          {#if coverless}<button type="button" class="chip" aria-pressed={bare} onclick={() => { bare = !bare; }}><Icon name="image" size={14} />no cover · {coverless}</button>{/if}
          <select class="chip sort" aria-label="sort tracks" bind:value={sort}>
            <option value="recent">recent</option>
            <option value="title">title</option>
            <option value="plays">most played</option>
          </select>
        {/if}
      </div>
      </div>

      <div id="creator-tracks" role="tabpanel" aria-labelledby="creator-tracks-tab" hidden={tab !== 'tracks'}>
        {#if query.trim() && (foundAlbums.length || ownAlbums.length)}
          <h2 class="group"><span>albums</span></h2>
          <ul class="hits" aria-label="matching albums">
            {#each ownAlbums.slice(0, 3) as own (own.name)}{@render ownAlbum(own)}{/each}
            {#each foundAlbums.slice(0, Math.max(0, 3 - ownAlbums.length)) as list (list.record.uri)}
              <li><a href={`/album/${list.id}`}>
                <span class="thumb"><CollectionArtwork {list} /></span>
                <span class="names"><b>{@render marked(list.metadata.name || 'untitled album')}</b><small>album · {count(list.metrics.member_count, 'track')}</small></span>
                <Icon name="chevron" size={18} />
              </a></li>
            {/each}
          </ul>
          <h2 class="group"><span>tracks</span>{#if everything}<span>{found.length} of {everything.length}</span>{/if}</h2>
        {/if}
        {#if found.length && everything}
          <CoverWall tracks={found} {everything} months={!filtered && sort === 'recent'} {badge} {albumHref} onalbum={openAlbum} />
        {/if}
        {#if everything && everything.length && !found.length}
          <p class="state" role="status">nothing matches. <button class="text-button" type="button" onclick={clearFilters}>clear search and filters</button></p>
        {/if}
        {#if privateError}
          <LoadFailed what="your private tracks" retry={load} busy={loading} />
        {/if}
      </div>

      <div id="creator-albums" role="tabpanel" aria-labelledby="creator-albums-tab" hidden={tab !== 'albums'}>
        <ul class="hits albums" aria-label="your albums">
          {#each ownAlbums as own (own.name)}{@render ownAlbum(own)}{/each}
          {#each foundAlbums as list (list.record.uri)}
            <li><a href={`/album/${list.id}`}>
              <span class="thumb"><CollectionArtwork {list} /></span>
              <span class="names"><b>{@render marked(list.metadata.name || 'untitled album')}</b><small>{count(list.metrics.member_count, 'track')}{#if list.metrics.total_plays} · {count(list.metrics.total_plays, 'play')}{/if}</small></span>
              <Icon name="chevron" size={18} />
            </a></li>
          {/each}
        </ul>
        {#if albumsError}<LoadFailed what="your albums" retry={load} busy={loading} />
        {:else if !albums}<Loading label="loading your albums" inline />
        {:else if !albumCount}<p class="state">no albums yet. <a href="/create-album">make one</a> from what you've uploaded.</p>
        {:else if !foundAlbums.length && !ownAlbums.length}<p class="state" role="status">no albums match “{query.trim()}”.</p>{/if}
      </div>

      {#if catalogError}
        <LoadFailed what="your uploads" retry={load} busy={loading} />
      {:else if !everything}
        <Loading label="loading your uploads" inline />
      {:else if !everything.length && tab === 'tracks'}
        <p class="state">nothing uploaded yet. <a href="/upload">upload your first track</a>.</p>
      {/if}
    </section>

  </div>
  <Sheet bind:this={accounts} title="your accounts"><div class="accounts"><AccountMenu showYou={false} close={() => accounts?.close()} /></div></Sheet>
</div>

<style>
  .portal { container: portal / inline-size; max-width: 76rem; }
  .head { display: flex; align-items: center; gap: 1rem; }
  .avatar { width: 4.25rem; flex: 0 0 4.25rem; border-radius: 50%; overflow: hidden; }
  .who { flex: 1; min-width: 0; }
  .accounts { padding: 0 0.6rem; }
  .name { display: inline; padding: 0; outline-offset: -2px; border: 0; background: none; color: inherit; font: inherit; text-align: start; cursor: pointer; }
  .name :global(svg) { color: var(--muted); vertical-align: middle; }
  h1 { font-size: clamp(1.4rem, 4vw, 2rem); line-height: 1.15; overflow-wrap: anywhere; display: -webkit-box; -webkit-box-orient: vertical; -webkit-line-clamp: 2; line-clamp: 2; overflow: hidden; }
  .who p { margin-top: 0.15rem; }
  .who a { color: var(--accent); }
  .edit-profile { display: inline-flex; align-items: center; gap: 0.4rem; flex: none; min-height: 2.5rem; padding: 0 0.9rem; border: 1px solid var(--line); border-radius: 999px; background: var(--surface); color: var(--text); font-weight: 700; font-size: var(--t-14); white-space: nowrap; }
  .edit-profile:hover { background: var(--hover); text-decoration: none; }
  .head-settings { display: grid; place-items: center; flex: none; width: 2.5rem; height: 2.5rem; border-radius: 50%; color: var(--muted); }
  .head-links { display: flex; }
  .bell { position: relative; }
  .new { position: absolute; top: 0.55rem; right: 0.6rem; width: 0.55rem; height: 0.55rem; border-radius: 50%; background: var(--accent); box-shadow: 0 0 0 2px var(--bg); }
  .head-settings:hover { background: var(--hover); }
  .numbers { display: flex; flex-wrap: wrap; gap: 0.2rem 0.9rem; margin: 0.8rem 0 0; color: var(--muted); font-size: var(--t-14); }
  .numbers b { color: var(--text); font-variant-numeric: tabular-nums; }

  .actions { display: grid; grid-template-columns: 1.5fr 1fr 1fr; gap: 0.5rem; margin: 0.9rem 0 1rem; max-width: 34rem; }
  .action { display: inline-flex; align-items: center; justify-content: center; gap: 0.55rem; min-height: 3rem; padding: 0 0.95rem; border: 1px solid var(--line); border-radius: 0.85rem; background: var(--surface); color: var(--text); font-weight: 700; white-space: nowrap; position: relative; }
  .action:hover { background: var(--hover); text-decoration: none; }
  .action :global(svg) { color: var(--accent); flex: none; }
  .action.primary { background: var(--accent); border-color: var(--accent); color: var(--on-accent); }
  .action.primary :global(svg) { color: var(--on-accent); }
  .action.primary:hover { background: var(--accent); filter: brightness(1.08); }
  .status { position: absolute; top: 0.35rem; right: 0.45rem; display: inline-flex; align-items: center; gap: 0.35rem; color: var(--muted); font-weight: 400; font-size: var(--t-13-6); }
  .status .long { display: none; }
  .dot { width: 0.45rem; height: 0.45rem; border-radius: 50%; background: #4fc37a; flex: none; }

  /* search and filters stay at the top while the wall scrolls */
  .tools { position: sticky; top: 0; z-index: 3; margin-inline: -0.5rem; padding: 0.5rem 0.5rem 0.35rem; background: var(--bg); }
  .search-row { display: flex; gap: 0.5rem; }
  .search { flex: 1; min-width: 0; display: flex; align-items: center; gap: 0.6rem; min-height: 2.9rem; padding: 0 0.6rem 0 0.85rem; border: 1px solid var(--line); border-radius: 0.75rem; background: var(--surface); color: var(--muted); }
  .search:focus-within { border-color: var(--accent); box-shadow: 0 0 0 3px color-mix(in srgb, var(--accent) 22%, transparent); }
  .search input { flex: 1; min-width: 0; border: 0; background: none; color: var(--text); font-size: max(16px, 1rem); outline: none; padding: 0.5rem 0; }
  .search input::-webkit-search-cancel-button { display: none; }
  .key { font-family: inherit; font-size: var(--t-12); color: var(--muted); border: 1px solid var(--line); border-radius: 0.3rem; padding: 0 0.4rem; }
  @media (hover: none), (max-width: 720px) { .key { display: none; } }
  .clear { display: grid; place-items: center; width: 2.25rem; height: 2.25rem; border: 0; border-radius: 50%; background: none; color: var(--muted); }
  .clear:hover { background: var(--hover); }
  .chip.sort { margin-inline-start: auto; color: var(--text); }

  .filters { display: flex; flex-wrap: wrap; align-items: center; gap: 0.4rem; margin: 0.55rem 0 0; }
  .tabs { display: flex; padding: 0.2rem; border-radius: 0.7rem; background: var(--raised); margin-inline-end: 0.35rem; }
  .tabs button { border: 0; border-radius: 0.55rem; padding: 0.4rem 0.8rem; background: none; color: var(--muted); font-size: var(--t-14); }
  .tabs button[aria-selected='true'] { background: var(--surface); color: var(--text); font-weight: 700; box-shadow: 0 1px 3px rgb(0 0 0 / 0.18); }
  .chip { display: inline-flex; align-items: center; gap: 0.35rem; min-height: 2.1rem; padding: 0 0.75rem; border: 1px solid var(--line); border-radius: 999px; background: none; color: var(--muted); font-size: var(--t-14); max-width: 12rem; white-space: nowrap; }
  .chip:hover { background: var(--hover); }
  .chip[aria-pressed='true'], .chip.on { color: var(--text); background: color-mix(in srgb, var(--accent) 18%, transparent); border-color: color-mix(in srgb, var(--accent) 45%, transparent); }
  select.chip { appearance: auto; }
  /* a select under 16px makes iOS zoom the page when it opens */
  @media (hover: none) { select.chip { font-size: max(16px, 1rem); } }

  .group { display: flex; justify-content: space-between; font-size: var(--t-13-6); font-weight: 400; color: var(--muted); margin: 0.9rem 0.15rem 0.4rem; }
  .hits { list-style: none; margin: 0; padding: 0; display: grid; gap: 0.4rem; }
  .hits a, .hits button { width: 100%; display: flex; align-items: center; gap: 0.75rem; padding: 0.5rem 0.65rem; border: 1px solid var(--line); border-radius: 0.75rem; background: var(--surface); color: var(--text); font: inherit; text-align: start; }
  .hits a:hover, .hits button:hover { background: var(--hover); text-decoration: none; }
  .hits.albums { margin-top: 0.6rem; }
  .names { display: grid; flex: 1; min-width: 0; }
  .names b { font-weight: 650; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; color: var(--text); }
  .names small { color: var(--muted); font-size: var(--t-12-8); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .thumb { width: 2.75rem; flex: 0 0 2.75rem; border-radius: 0.4rem; overflow: hidden; }
  mark { background: color-mix(in srgb, var(--accent) 28%, transparent); color: inherit; border-radius: 0.2rem; }

  @container portal (max-width: 40rem) {
    .head { gap: 0.75rem; }
    .avatar { width: 3.25rem; flex-basis: 3.25rem; }
    .who p a, .who p span[aria-hidden] { display: none; }
    .head { display: grid; grid-template-columns: auto minmax(0, 1fr) auto; grid-template-areas: 'avatar who settings' 'avatar edit settings'; row-gap: 0.35rem; }
    .avatar { grid-area: avatar; align-self: center; }
    .who { grid-area: who; }
    .head-links { grid-area: settings; align-self: start; }
    .edit-profile { grid-area: edit; justify-self: start; min-height: 2.25rem; padding: 0 0.75rem; }
    .actions { max-width: none; }
    .filters { flex-wrap: nowrap; overflow-x: auto; scrollbar-width: none; margin-inline: -1rem; padding-inline: 1rem; }
    .filters > * { flex: none; }
    .chip.sort { margin-inline-start: 0; }
  }
</style>
