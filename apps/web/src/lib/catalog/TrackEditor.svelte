<script lang="ts">
  import { sayFailure } from '@plyr/next-core/plain-error';
  import { pathPart } from '@plyr/next-core/site-paths';
  import { audioAccept } from '$lib/media/accept';
  import TagInput from '$lib/publishing/TagInput.svelte';
  import ContentLabels from '$lib/publishing/ContentLabels.svelte';
  import { recordSelfLabels } from '@plyr/next-core/content-labels';
  import { goto } from '$app/navigation';
  import { onMount, tick, untrack } from 'svelte';
  import { isOpen } from '@plyr/next-core/access/policy';
  import { trackIdFromUri, type AwaitStatus, type Track } from '@plyr/next-core/api';
  import { TrackRevisionConflict } from '@plyr/next-core/pds';
  import { canReplaceTrackAudio, TrackWriteUnconfirmed, validateReplacementAudio } from '@plyr/next-core/publishing/track-audio';
  import { recordTags } from '@plyr/next-core/publishing/track-tags';
  import { api } from '$lib/api';
  import { toast } from '$lib/toast.svelte';
  import { auth } from '$lib/auth';
  import { coverImage } from '$lib/media/cover-image';
  import { uploadQueue } from '$lib/upload';
  import { createPds } from '$lib/pds';
  import { player } from '$lib/player.svelte';
  import { privateMusic } from '$lib/private-library';
  import { resolve } from '$app/paths';
  import { editableTrack } from '@plyr/next-core/publishing/editable-track';
  import type { TrackRevision } from '@plyr/next-core/publishing/track-edits';
  import LeaveGuard from '$lib/ui/LeaveGuard.svelte';
  import Loading from '$lib/ui/Loading.svelte';
  import { backInstead, leaveEditor } from '$lib/ui/opened-from';
  import { fileSize } from '@plyr/next-core/file-size';
  import { clock } from '$lib/tracks';
  import Icon from '$lib/ui/Icon.svelte';
  import { displayUrl } from '@plyr/next-core/artwork';
  import EditorPanel from './EditorPanel.svelte';
  import TrackVersions from './TrackVersions.svelte';
  import type { TrackVersion } from '@plyr/next-core/publishing/track-versions';
  import { notThere } from '@plyr/next-core/moved-track';
  import { movedTrack } from './moved-track';
  import AccessPicker from '$lib/publishing/AccessPicker.svelte';
  import { audienceOf } from '@plyr/next-core/access/audience';
  import { choiceChanged, choiceDownloads, choiceRules, moveBlocked, moveWarning, settleMove, trackChoice, type TrackChoice } from '@plyr/next-core/access/track-choice';
  import { accessProblem, type AccessDraft, type UploadOptions } from '@plyr/next-core/publishing/upload-access';
  import { describePolicy } from '@plyr/next-core/access/policy';
  import { authConfig } from '$lib/auth-config';
  import { spacePolicies, trackMoves, trackPathAfter } from '$lib/access/track-choice';

  let { id, account, opened, follow }: { id: string; account: ReturnType<typeof auth.getAuth>; /** the address the editor was opened with */ opened: string; /** opens it at the address the track moved to */ follow: (id: string) => void } = $props();
  const source = untrack(() => editableTrack(id, {
    did: account.did!, repo: createPds(account), hidden: privateMusic(account), listed: listed => api.track(listed, { fresh: true })
  }));

  let track = $state.raw<Track>();
  let revision = $state.raw<TrackRevision>();
  let title = $state('');
  let album = $state('');
  let description = $state('');
  let tags = $state('');
  let tagsEdited = $state(false);
  let explicit = $state(false);
  let sexual = $state(false);
  let artwork = $state<File | null>();
  let artworkPreview = $state<string>();
  $effect(() => {
    const url = artwork && URL.createObjectURL(artwork);
    artworkPreview = url || undefined;
    if (url) return () => URL.revokeObjectURL(url);
  });
  let audio = $state<File>();
  let choice = $state.raw<TrackChoice>();
  let access = $state<AccessDraft>({ closed: false, ways: [] });
  let options = $state<UploadOptions>({ listed: true });
  let checked = $state(false);
  const audience = $derived(audienceOf(access));
  // plyr.fm storage serves the file openly, so a track kept there can only be open
  const value = $derived((revision?.value ?? {}) as Record<string, unknown>);
  const plyrStorage = $derived(typeof value.audioUrl === 'string' && !value.audioBlob && !value.audioSpace);
  const warning = $derived(track && choice ? moveWarning(track, choice.audience, audience, choice.access.ways.some(way => way.kind === 'supporter' || way.kind === 'purchase')) : undefined);
  let audioInput = $state<HTMLInputElement>();
  let artworkInput = $state<HTMLInputElement>();

  let live = false;
  const current = () => live && auth.getAuth().rpc === account.rpc;
  let loading = $state(true);
  let busy = $state(false);
  let imageBusy = $state(false);
  let conflict = $state(false);
  let confirm = $state(false);
  let failure = $state('');
  let conflictNotice = $state<HTMLDivElement>();
  let deleteNotice = $state<HTMLDivElement>();
  $effect(() => { if (deleteNotice) { deleteNotice.scrollIntoView({ block: 'nearest', behavior: 'smooth' }); deleteNotice.focus({ preventScroll: true }); } });
  let saved = $state<{ status: AwaitStatus }>();
  const trackPath = $derived(`/track/${pathPart(id)}`);
  const close = $derived(trackPath);
  // an older track's page lives at its old number
  const aliases = $derived([`/track/${opened}`, ...(track?.legacy_id ? [`/track/${track.legacy_id}`] : [])]);
  const cover = $derived(artwork === null ? undefined : artworkPreview ?? track?.media.artwork?.url ?? undefined);
  // an only-you cover that didn't load is still there
  const savedCover = $derived.by(() => {
    const record = revision?.value as Record<string, unknown> | undefined;
    return !!(track?.media.artwork || record?.imageBlob || record?.imageUrl);
  });
  const hasCover = $derived(artwork !== null && (!!cover || savedCover));
  const coverShown = $derived(cover ? displayUrl(cover, 240, window.devicePixelRatio) : undefined);
  const hidden = $derived(choice?.audience === 'only-you');
  // an older sign-in can move an only-you track but not rewrite it
  const detailsLocked = $derived(busy || confirm || hidden && !account.privateEditing);
  const locked = $derived(detailsLocked || imageBusy);
  // what the form held once it was filled in, to tell an edit from a look
  const form = () => JSON.stringify([title, album, description, tags, explicit, sexual, access, options]);
  let filled = $state<string>();
  const edited = $derived(filled !== undefined && (!!audio || artwork !== undefined || form() !== filled));
  const canReplace = $derived(!!track && isOpen(track) && !!revision && canReplaceTrackAudio(value));

  onMount(() => {
    live = true;
    void load();
    return () => { live = false; };
  });

  async function load() {
    failure = '';
    loading = true;
    try {
      const found = await source.load();
      const now = found ? undefined : await movedTrack(id);
      if (!current()) return;
      if (now) return follow(now);
      if (!found) { failure = 'couldn’t find this track.'; return; }
      const { track: item, revision: read } = found, record = read.value as Record<string, unknown>;
      const text = (key: string) => {
        const value = record[key];
        return typeof value === 'string' ? value : '';
      };
      tags = (recordTags(record.tags) ?? []).join('\n');
      title = text('title');
      album = text('album');
      description = text('description');
      const labels = recordSelfLabels(record);
      explicit = labels.includes('explicit');
      sexual = labels.includes('sexual');
      tagsEdited = false;
      audio = artwork = undefined;
      const chosen = await trackChoice(item, record, authConfig.AUDIO_SPACE_TYPE, spacePolicies(item.artist.did));
      if (!current()) return;
      choice = chosen;
      access = chosen.access;
      options = chosen.options;
      checked = false;
      if (location.hash === '#who-can-listen') void tick().then(() => document.getElementById('who-can-listen')?.scrollIntoView({ block: 'start' }));
      track = item;
      revision = read;
      conflict = confirm = false;
      filled = form();
    } catch (cause) {
      const missing = notThere(cause);
      const now = missing ? await movedTrack(id).catch(() => undefined) : undefined;
      if (!current()) return;
      if (now) return follow(now);
      failure = sayFailure(cause, 'could not load this track.');
    } finally { if (current()) loading = false; }
  }

  /** An earlier version is back: what's typed here stays, and saves on top of the record as it is now. */
  async function audioChanged(version: TrackVersion) {
    const read = await source.revision();
    if (!current()) return;
    revision = read;
    if (track) track = { ...track, metadata: { ...track.metadata, duration_seconds: version.durationSeconds ?? null } };
  }

  function chooseAudio(file?: File) {
    if (!file || !revision) return;
    try {
      validateReplacementAudio(value, file);
      audio = file;
      failure = '';
    } catch (error) {
      if (audioInput) audioInput.value = '';
      audio = undefined;
      failure = sayFailure(error, 'could not open this file.');
    }
  }

  async function chooseArtwork(file?: File) {
    if (!file || imageBusy) return;
    imageBusy = true;
    try {
      const cover = await coverImage(file);
      if (current()) { artwork = cover; failure = ''; }
    } catch (error) {
      if (current()) {
        if (artworkInput) artworkInput.value = '';
        failure = sayFailure(error, 'could not open cover art.');
      }
    } finally { if (current()) imageBusy = false; }
  }

  async function save(deleting: boolean) {
    if (!track || !revision || !current() || busy || saved || conflict || imageBusy || (confirm && !deleting)) return;
    busy = true;
    failure = '';
    try {
      if (deleting) {
        // The record is gone from the PDS once this resolves; the catalog follows on its own, so there is nothing left to edit.
        await source.remove(track);
        if (!current()) return;
        if (hidden) player.forgetPrivateTrack(track.record.uri);
        toast.add(`deleted "${track.metadata.title}"`, 'success');
        await goto('/portal', { replaceState: true, invalidateAll: true });
        return;
      }
      const from = choice?.audience ?? 'everyone', to = audience;
      const publicUri = `at://${account.did}/${authConfig.NSID.track}/${track.record.rkey}`;
      const moving = !!choice && choiceChanged(choice, access);
      checked = true;
      const problem = moving ? moveBlocked(account, from, to) ?? (to === 'supporters' ? accessProblem(access) : undefined) : undefined;
      if (problem) { failure = problem; return; }
      if (audio && moving && to !== 'everyone') { failure = 'save the new audio first, then change who can listen.'; return; }
      if (audio) await uploadQueue.checkReplacement(track.record.uri, audio);
      const rules = moving && to === 'supporters' ? await choiceRules(access) : [];
      const listed = to === 'only-you' ? undefined : options.listed;
      let status = await source.edit({
        title, album, description, artwork, tags: tagsEdited ? tags.split('\n') : undefined,
        listed, downloads: to === 'only-you' ? undefined : choiceDownloads(access, options), explicit, sexual
      }, revision);
      if (!current()) return;
      if (moving) {
        // the details are saved now, so a failed move retries against the record as it is
        revision = await source.revision();
        if (!current()) return;
        const cid = await trackMoves(account).move(track.record.rkey, from, to, rules);
        if (!current()) return;
        status = await settleMove(api.awaitRecord, publicUri, cid);
        if (!current()) return;
        toast.add(to === 'only-you' ? 'only you can see it now.' : to === 'everyone' ? 'anyone can play it now.' : 'saved who can listen.', 'success');
      }
      if (audio) await uploadQueue.replaceAudio(track.record.uri, audio, title || track.metadata.title, track.media?.artwork?.url ?? undefined);
      if (from === 'only-you' && moving && status !== 'indexed') {
        // its public page would say not found until the catalog has it
        toast.add('it shows up on plyr.fm in a moment.', 'success');
        await goto('/portal', { replaceState: true, invalidateAll: true });
        return;
      }
      saved = { status };
      const next = trackPathAfter(account.did!, track.record.rkey, from === 'only-you' ? `/track/${pathPart(trackIdFromUri(publicUri))}` : trackPath, to);
      if (to === 'only-you' || status === 'indexed' || status === 'deleted' || status === 'absent') await leaveEditor(next, next === trackPath ? aliases : []);
    } catch (error) {
      if (!live && auth.getAuth().rpc === account.rpc) toast.error(sayFailure(error, 'could not update this track.'));
      if (!current()) return;
      conflict = error instanceof TrackRevisionConflict || error instanceof TrackWriteUnconfirmed;
      failure = sayFailure(error, 'could not update this track.');
      if (conflict) {
        await tick();
        if (current()) conflictNotice?.focus();
      }
    } finally { if (current()) busy = false; }
  }
</script>

<LeaveGuard when={edited && !busy && !saved} />
{#if loading || !revision || saved}
  <EditorPanel title="edit track" {close} {aliases} busy={busy || imageBusy}>
    {#if loading}
      <Loading label="loading track" inline />
    {:else if saved}
      <p role="status" class="state">{saved.status === 'rejected' ? 'your change was saved. the catalog could not apply it.' : 'your change was saved. the catalog is catching up.'}</p>
      <a class="text-button" href={trackPath}>view track</a>
    {:else}
      <p role="alert" class="editor-error">{failure}</p>
      <button class="text-button" onclick={load}>try again</button>
    {/if}
  </EditorPanel>
{:else}
  <form class="editor" onsubmit={event => { event.preventDefault(); void save(false); }}>
    <input type="file" aria-label="cover image" hidden accept="image/*,.heic,.heif" bind:this={artworkInput} onchange={event => chooseArtwork(event.currentTarget.files?.[0])} />
    {#if canReplace}<input type="file" aria-label="replacement audio" hidden accept={audioAccept()} bind:this={audioInput} onchange={event => chooseAudio(event.currentTarget.files?.[0])} />{/if}
    {#if conflict}
      <div class="notice" bind:this={conflictNotice} tabindex="-1">
        <p role="alert">{failure}</p>
        <button type="button" class="text-button" onclick={load}>discard draft and reload</button>
      </div>
    {/if}
    <header class="hero">
      <div class="backdrop" aria-hidden="true">{#if coverShown}<img src={coverShown} alt="" />{/if}</div>
      <div class="cover-slot">
        <button type="button" class="cover" class:empty={!hasCover} disabled={locked} onclick={() => artworkInput?.click()} aria-label={hasCover ? 'change cover' : 'add a cover'}>
          {#if cover}
            <img src={coverShown} alt="" width="240" height="240" />
            <span class="cover-chip"><Icon name="image" size={15} /><b>{imageBusy ? 'preparing…' : 'change cover'}</b></span>
          {:else}
            <span class="cover-empty">
              <Icon name="image" size={30} stroke={1.6} />
              <b>{imageBusy ? 'preparing your cover…' : hasCover ? 'change cover' : 'add a cover'}</b>
              {#if !hasCover}<small>optional · any photo or image</small>{/if}
            </span>
          {/if}
        </button>
        {#if hasCover}
          <button type="button" class="remove" disabled={locked} aria-label="remove cover" onclick={() => { artwork = savedCover ? null : undefined; if (artworkInput) artworkInput.value = ''; }}><Icon name="remove" size={16} /></button>
        {:else if artwork === null}
          <button type="button" class="chip action keep" disabled={locked} onclick={() => { artwork = undefined; }}>keep current cover</button>
        {/if}
      </div>
      <div class="copy">
        <span class="kind">edit track</span>
        <input class="title" bind:value={title} aria-label="title" maxlength="256" required placeholder="name this track" disabled={detailsLocked} />
        {#if !title.trim()}<p class="problem">a track needs a title.</p>{/if}
        <div class="meta">
          {#if track?.metadata.duration_seconds}<span class="chip strong">{clock(track.metadata.duration_seconds)}</span>{/if}
          {#if audio}
            <span class="chip file" title={audio.name}>new audio · {audio.name} · {fileSize(audio.size)}</span>
            <button type="button" class="chip action" disabled={locked} onclick={() => { audio = undefined; if (audioInput) audioInput.value = ''; }}>keep current audio</button>
          {:else if canReplace}
            <button type="button" class="chip action" disabled={locked || conflict} onclick={() => audioInput?.click()}><Icon name="wave" size={15} />replace audio</button>
            {#if track}<TrackVersions uri={track.record.uri} title={track.metadata.title} cover={track.media.artwork?.url ?? undefined} {account} disabled={locked || conflict} onrestored={audioChanged} />{/if}
          {/if}
        </div>
        {#if hidden && !account.privateEditing}<p class="subtle note">to change anything but who can listen, <a href={resolve(`/login?${new URLSearchParams({ return_to: `/edit-track/${pathPart(id)}` })}`)}>sign in again</a>.</p>{/if}
        {#if artwork === null}<p class="subtle note">the cover will be removed when you save.</p>{/if}
        {#if audio}<p class="subtle note">the new audio uploads in the background and the track plays its current audio until it’s ready. title, likes and playlists stay. the audio it has now stays under versions, so you can put it back.</p>{/if}
      </div>
    </header>

    <div class="fields">
      <div class="who">
      {#if track}
        <AccessPicker dense bind:access bind:options title={title || track.metadata.title} disabled={busy || confirm} {checked} {plyrStorage} selling={false} shared={choice?.shared} {warning} locked={plyrStorage ? 'this track’s audio is stored on plyr.fm, so it stays open to everyone.' : undefined} />
        {#if choice?.shared && audience === 'supporters'}<p class="subtle note">this track shares its ways in with others it was closed with, so changing them changes those too.</p>{/if}
        {#if choice?.others.length}<p class="subtle note">also set up elsewhere, and left as it is: {choice.others.map(describePolicy).join(', ')}.</p>{/if}
      {/if}
      </div>
      <section class="panel" aria-label="about this track">
        <label class="field"><span>album</span><input bind:value={album} maxlength="256" placeholder="optional" disabled={detailsLocked} /></label>
        <TagInput bind:value={tags} hint={false} onedit={() => { tagsEdited = true; }} disabled={detailsLocked} />
        <label class="field"><span>description</span><textarea bind:value={description} maxlength="5000" rows="4" placeholder="liner notes, credits, lyrics…" disabled={detailsLocked}></textarea></label>
        {#if description.length > 4500}<p class="subtle count">{description.length} / 5000</p>{/if}
        <div class="labels"><ContentLabels bind:explicit bind:sexual disabled={detailsLocked} /></div>
      </section>
    </div>

    {#if failure && !conflict}<p role="alert" class="problem">{failure}</p>{/if}
    {#if confirm}
      <div class="notice danger-zone" role="alert" tabindex="-1" bind:this={deleteNotice}>
        <p>delete “{track?.metadata.title}”? {hidden ? '' : 'it comes off your profile and plyr.fm, along with its likes and plays. '}keep your original file: this can't be undone.</p>
        <div class="actions">
          <button type="button" class="pill danger" disabled={busy} onclick={() => save(true)}>{busy ? 'deleting…' : 'delete track'}</button>
          <button type="button" class="pill" disabled={busy} onclick={() => { confirm = false; }}>keep it</button>
        </div>
      </div>
    {:else}
      <button type="button" class="delete" disabled={busy || conflict || imageBusy} onclick={() => { confirm = true; }}><Icon name="trash" size={17} />delete</button>
    {/if}
    <div class="bar" data-bottom-bar>
      {#if !busy}<a class="cancel" href={close} onclick={event => backInstead(event, aliases)}>cancel</a>{/if}
      <button class="pill primary submit" type="submit" disabled={busy || conflict || imageBusy || confirm || !title.trim()}>{busy && !confirm ? 'saving…' : 'save'}</button>
    </div>
  </form>
{/if}

<style>
  .editor { max-width: 69rem; margin: 0 auto; display: grid; grid-template-columns: minmax(0, 1fr); gap: 1rem; }
  .problem { color: var(--danger); font-size: var(--t-14-4); }
  .subtle { color: var(--muted); }
  .note { font-size: var(--t-13-6); line-height: 1.4; }
  .danger-zone { scroll-margin-bottom: calc(var(--bar-offset, 0px) + 6.5rem); }
  .notice { display: grid; gap: 0.6rem; padding: 0.9rem 1rem; border: 1px solid var(--line); border-radius: 0.9rem; background: var(--surface); }
  .notice:focus { outline: none; }
  .danger-zone { border-color: color-mix(in srgb, var(--danger) 45%, var(--line)); }
  .actions { display: flex; flex-wrap: wrap; gap: 0.5rem; }
  .pill { display: inline-flex; align-items: center; justify-content: center; gap: 0.5rem; min-height: 2.75rem; padding: 0 1.35rem; border: 0; border-radius: 999px; background: var(--raised); color: var(--text); font-weight: 700; }
  .pill.primary { background: var(--accent); color: var(--on-accent); }
  .pill.primary:hover:not(:disabled) { filter: brightness(1.08); }
  .pill.danger { background: var(--danger); color: var(--bg); }

  .hero { position: relative; isolation: isolate; display: grid; grid-template-columns: clamp(11rem, 18vw, 15rem) minmax(0, 1fr); align-items: end; gap: clamp(1.25rem, 3vw, 2.25rem); padding-block: 0.5rem 1rem; }
  .backdrop { position: absolute; z-index: -1; inset: -3rem calc(-1 * clamp(1rem, 3vw, 2.25rem)) -2rem; overflow: hidden; pointer-events: none; mask-image: linear-gradient(to bottom, transparent, black 25%, black 45%, transparent); }
  .backdrop img { width: 100%; height: 100%; object-fit: cover; filter: blur(48px) saturate(1.2); transform: scale(1.3); opacity: 0.55; }
  .cover-slot { position: relative; min-width: 0; display: grid; gap: 0.5rem; justify-items: center; }
  .cover { position: relative; display: block; width: 100%; aspect-ratio: 1; padding: 0; overflow: hidden; border-radius: 0.75rem; border: 0; background: var(--raised); box-shadow: 0 1.1rem 2.5rem rgb(0 0 0 / 0.3); }
  .cover:disabled { opacity: 1; }
  .cover.empty { box-shadow: none; border: 2px dashed var(--line); background: var(--surface); }
  .cover.empty:hover:not(:disabled) { border-color: var(--accent); }
  .cover img { width: 100%; height: 100%; object-fit: cover; }
  .cover-chip { position: absolute; left: 0.6rem; bottom: 0.6rem; display: inline-flex; align-items: center; gap: 0.35rem; padding: 0.35rem 0.7rem; border-radius: 999px; background: rgb(0 0 0 / 0.55); color: white; font-size: var(--t-12-8); font-weight: 700; backdrop-filter: blur(8px); }
  .cover-empty { height: 100%; display: grid; place-items: center; align-content: center; gap: 0.4rem; padding: 1rem; color: var(--faint); }
  .cover-empty b { color: var(--text); }
  .cover-empty small { font-size: var(--t-12-8); }
  .remove { position: absolute; top: 0.5rem; right: 0.5rem; width: 2rem; height: 2rem; display: grid; place-items: center; border: 0; border-radius: 50%; background: rgb(0 0 0 / 0.55); color: white; backdrop-filter: blur(8px); }
  .copy { flex: 1; min-width: 0; display: grid; gap: 0.6rem; }
  .copy > * { max-width: 100%; min-width: 0; }
  .kind { color: var(--muted); font-size: var(--t-13-6); font-weight: 650; }
  .title { width: 100%; min-width: 0; padding: 0 0 0.2rem; border: 0; border-bottom: 1px solid color-mix(in srgb, var(--text) 18%, transparent); outline: 0; background: none; color: var(--text); font-size: clamp(1.75rem, 4.2vw, 3rem); font-weight: 800; letter-spacing: -0.03em; line-height: 1.15; text-overflow: ellipsis; }
  .title:focus { border-bottom-color: var(--accent); }
  .title::placeholder { color: var(--faint); opacity: 0.7; }
  .meta { display: flex; flex-wrap: wrap; gap: 0.45rem; }
  .chip { display: inline-flex; align-items: center; gap: 0.35rem; min-height: 2rem; max-width: 100%; padding: 0.3rem 0.8rem; border: 0; border-radius: 999px; background: color-mix(in srgb, var(--raised) 85%, transparent); color: var(--muted); font-size: var(--t-13-6); }
  .chip.strong { color: var(--text); font-weight: 700; font-variant-numeric: tabular-nums; }
  .chip.file { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; display: inline-block; line-height: 1.4rem; }
  .chip.action { color: var(--text); font-weight: 700; }
  .chip.action:hover:not(:disabled) { background: var(--hover); }

  .fields { display: grid; grid-template-columns: minmax(0, 1.1fr) minmax(0, 0.9fr); gap: 1rem; align-items: start; }
  .who { grid-column: 2; display: grid; gap: 0.6rem; min-width: 0; }
  .panel { grid-area: 1 / 1; display: grid; gap: 1.1rem; min-width: 0; padding: 1.1rem; background: var(--surface); border: 1px solid var(--line); border-radius: 0.9rem; }
  .labels { display: grid; gap: 1rem; padding-top: 1.1rem; border-top: 1px solid var(--line); }
  .field { display: grid; gap: 0.4rem; }
  .field > span { font-size: var(--t-12-8); font-weight: 700; color: var(--faint); letter-spacing: 0.04em; }
  .field :is(input, textarea) { width: 100%; min-width: 0; padding: 0.65rem 0.8rem; border: 1px solid var(--line); border-radius: 0.65rem; background: var(--bg); color: inherit; line-height: 1.4; }
  .field textarea { resize: vertical; }
  .field :is(input, textarea):focus { outline: 2px solid var(--accent); outline-offset: 1px; }
  .count { font-size: var(--t-12-8); text-align: right; }

  .bar { position: sticky; bottom: calc(1rem + var(--bar-offset, 0px)); z-index: 3; display: flex; align-items: center; justify-self: end; gap: 0.75rem; padding: 0.5rem; border-radius: 999px; background: var(--glass); border: 1px solid var(--line); backdrop-filter: blur(18px); box-shadow: 0 0.6rem 2rem rgb(0 0 0 / 0.14); }
  .delete { justify-self: start; display: inline-flex; align-items: center; gap: 0.4rem; min-height: 2.75rem; padding: 0 0.9rem; border: 0; border-radius: 999px; background: none; color: var(--danger); font-weight: 600; }
  .delete:hover:not(:disabled) { background: var(--hover); }
  .cancel { display: inline-flex; align-items: center; min-height: 2.75rem; padding: 0 0.9rem; border-radius: 999px; color: var(--muted); font-weight: 600; }
  .cancel:hover { background: var(--hover); text-decoration: none; }
  .submit { min-height: 3rem; padding: 0 1.75rem; font-size: var(--t-16); }

  @media (max-width: 720px) {
    .hero { grid-template-columns: 7rem minmax(0, 1fr); align-items: center; gap: 1rem; padding-block: 0 0.25rem; }
    .backdrop { inset: -2rem -1rem -2rem; }
    .cover-chip { left: 0.4rem; bottom: 0.4rem; padding: 0.4rem; }
    .cover-chip b, .cover-empty small { display: none; }
    .cover-empty b { font-size: var(--t-12-8); }
    .remove { top: 0.35rem; right: 0.35rem; width: 1.75rem; height: 1.75rem; }
    .remove::before { content: ''; position: absolute; inset: -0.5rem; }
    .copy { gap: 0.4rem; }
    .title { font-size: 1.6rem; }
    .fields { grid-template-columns: minmax(0, 1fr); }
    .who, .panel { grid-area: auto; }
    .bar { gap: 0.25rem; padding: 0.4rem; }
  }
</style>
