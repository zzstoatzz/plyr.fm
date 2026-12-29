<script lang="ts">
  import { sayFailure } from '@plyr/next-core/plain-error';
  import { goto } from '$app/navigation';
  import { resolve } from '$app/paths';
  import { onMount, untrack } from 'svelte';
  import type { Track } from '@plyr/next-core/api';
  import { trackIdFromUri } from '@plyr/next-core/api';
  import { audienceOf } from '@plyr/next-core/access/audience';
  import { choiceDownloads, choiceRules, moveBlocked, settleMove } from '@plyr/next-core/access/track-choice';
  import { accessProblem, type AccessDraft, type UploadOptions } from '@plyr/next-core/publishing/upload-access';
  import { api } from '$lib/api';
  import { auth } from '$lib/auth';
  import { authConfig } from '$lib/auth-config';
  import { privateMusic } from '$lib/private-library';
  import { coverImage } from '$lib/media/cover-image';
  import { displayUrl } from '@plyr/next-core/artwork';
  import Icon from '$lib/ui/Icon.svelte';
  import { toast } from '$lib/toast.svelte';
  import { trackMoves } from '$lib/access/track-choice';
  import AccessPicker from '$lib/publishing/AccessPicker.svelte';
  import LeaveGuard from '$lib/ui/LeaveGuard.svelte';
  import Loading from '$lib/ui/Loading.svelte';
  import { backInstead, leaveEditor } from '$lib/ui/opened-from';
  import EditorPanel from './EditorPanel.svelte';
  import { movedTrack } from './moved-track';

  // an only-you track lives in the private space: its cover and title are rewritten there, and who can listen moves it out
  let { account, rkey, opened, follow }: { account: ReturnType<typeof auth.getAuth>; rkey: string; /** the address the editor was opened with */ opened: string; /** opens it at the address the track moved to */ follow: (id: string) => void } = $props();
  const pds = untrack(() => privateMusic(account));
  const did = untrack(() => account.did!);
  const close = $derived(`/track/${encodeURIComponent(`${did}|${rkey}`)}`);
  const aliases = $derived([`/track/${opened}`]);
  let track = $state.raw<Track>();
  let loading = $state(true);
  let busy = $state(false);
  let checked = $state(false);
  let failure = $state('');
  let access = $state<AccessDraft>({ closed: true, ways: [] });
  let options = $state<UploadOptions>({ listed: true });
  const audience = $derived(audienceOf(access));
  let title = $state('');
  // undefined keeps the current cover, null removes it
  let artwork = $state<File | null>();
  let artworkInput = $state<HTMLInputElement>();
  let artworkPreview = $state<string>();
  let imageBusy = $state(false);
  $effect(() => {
    const url = artwork ? URL.createObjectURL(artwork) : undefined;
    artworkPreview = url;
    if (url) return () => URL.revokeObjectURL(url);
  });
  const cover = $derived(artwork === null ? undefined : artworkPreview ?? track?.media.artwork?.url ?? undefined);
  const renamed = $derived(!!track && title.trim() !== track.metadata.title);
  const detailsChanged = $derived(renamed || artwork !== undefined);
  const editLocked = $derived(busy || imageBusy || !account.privateEditing);
  let live = false;
  const current = () => live && auth.getAuth().rpc === account.rpc;

  onMount(() => {
    live = true;
    pds.track(rkey)
      .then(async found => {
        const now = found ? undefined : await movedTrack(`${did}|${rkey}`);
        if (!current()) return;
        if (now) return follow(now);
        track = found; title = found?.metadata.title ?? ''; if (!found) failure = 'couldn’t find this track.';
      })
      .catch(() => { if (current()) failure = 'could not load this track.'; })
      .finally(() => { if (current()) loading = false; });
    return () => { live = false; };
  });

  async function chooseArtwork(file?: File) {
    if (!file || imageBusy) return;
    imageBusy = true;
    try {
      const image = await coverImage(file);
      if (current()) { artwork = image; failure = ''; }
    } catch (error) {
      if (current()) {
        if (artworkInput) artworkInput.value = '';
        failure = sayFailure(error, 'could not open cover art.');
      }
    } finally { if (current()) imageBusy = false; }
  }

  async function save(event: SubmitEvent) {
    event.preventDefault();
    const moving = audience !== 'only-you';
    if (!track || busy || imageBusy || (!moving && !detailsChanged)) return;
    if (!title.trim()) { failure = 'a track needs a title.'; return; }
    checked = true;
    failure = (detailsChanged && !account.privateEditing ? 'sign in again to edit this track.' : undefined)
      ?? (moving ? moveBlocked(account, 'only-you', audience) ?? (audience === 'supporters' ? accessProblem(access) : undefined) : undefined) ?? '';
    if (failure) return;
    busy = true;
    try {
      if (detailsChanged) {
        const edited = await pds.edit(rkey, { ...(renamed ? { title } : {}), ...(artwork !== undefined ? { artwork } : {}) });
        if (!current()) return;
        track = edited;
        artwork = undefined;
        if (artworkInput) artworkInput.value = '';
        if (!moving) { toast.add('saved.', 'success'); await leaveEditor(close, aliases); return; }
      }
      const rules = audience === 'supporters' ? await choiceRules(access) : [];
      const downloads = choiceDownloads(access, options);
      const cid = await trackMoves(account).move(rkey, 'only-you', audience, rules, { ...(options.listed ? {} : { visibility: 'unlisted' }), ...(downloads ? { downloadPolicy: downloads } : {}) });
      if (!current()) return;
      const uri = `at://${did}/${authConfig.NSID.track}/${rkey}`;
      const status = await settleMove(api.awaitRecord, uri, cid);
      if (!current()) return;
      if (status !== 'indexed') {
        // the track page would 404 until the catalog has it
        toast.add('saved. it shows up on plyr.fm in a moment.', 'success');
        await goto('/portal', { replaceState: true, invalidateAll: true });
        return;
      }
      toast.add(audience === 'everyone' ? 'anyone can play it now.' : 'saved who can listen.', 'success');
      await goto(`/track/${encodeURIComponent(trackIdFromUri(uri))}`, { replaceState: true, invalidateAll: true });
    } catch (error) {
      if (current()) failure = sayFailure(error, moving ? 'could not change who can listen. try again.' : 'could not save your changes. try again.');
    } finally { if (current()) busy = false; }
  }
</script>

<LeaveGuard when={(detailsChanged || audience !== 'only-you') && !busy} />
<EditorPanel title="edit track" {close} {aliases} {busy}>
  {#if loading}
    <Loading label="loading track" inline />
  {:else if !track}
    <p role="alert" class="editor-error">{failure}</p>
  {:else}
    <form class="private" onsubmit={save}>
      <input type="file" aria-label="cover image" hidden accept="image/*,.heic,.heif" bind:this={artworkInput} onchange={event => chooseArtwork(event.currentTarget.files?.[0])} />
      <div class="head">
        <div class="cover-slot">
          <button type="button" class="cover" class:empty={!cover} disabled={editLocked} onclick={() => artworkInput?.click()} aria-label={cover ? 'change cover' : 'add a cover'}>
            {#if cover}<img src={displayUrl(cover, 96, window.devicePixelRatio)} alt="" width="96" height="96" />{:else}<Icon name="image" size={26} stroke={1.6} />{/if}
            <span class="pen" aria-hidden="true"><Icon name="edit" size={13} /></span>
          </button>
          {#if cover}
            <button type="button" class="remove" disabled={editLocked} aria-label="remove cover" onclick={() => { artwork = artwork || !track?.media.artwork ? undefined : null; if (artworkInput) artworkInput.value = ''; }}><Icon name="remove" size={14} /></button>
          {/if}
        </div>
        <label class="field"><span>title</span><input bind:value={title} maxlength="256" required disabled={editLocked} /></label>
      </div>
      {#if !account.privateEditing}<p class="subtle">to change the cover or title, <a href={resolve(`/login?${new URLSearchParams({ return_to: `/edit-track/${encodeURIComponent(`${did}|${rkey}`)}` })}`)}>sign in again</a>.</p>{/if}
      {#if imageBusy}<p class="subtle">preparing your cover…</p>{/if}
      {#if artwork === null}<p class="subtle">the cover will be removed when you save. <button type="button" class="text-button" onclick={() => { artwork = undefined; }}>keep it</button></p>{/if}
      <AccessPicker bind:access bind:options title={title || track.metadata.title} disabled={busy} {checked} selling={false} />
      {#if failure}<p role="alert" class="editor-error">{failure}</p>{/if}
      <div class="editor-actions">
        {#if !busy}<a class="text-button" href={close} onclick={event => backInstead(event, aliases)}>cancel</a>{/if}
        <button class="text-button editor-save" type="submit" disabled={busy || imageBusy || (audience === 'only-you' && !detailsChanged)}>{busy ? 'saving…' : 'save'}</button>
      </div>
    </form>
  {/if}
</EditorPanel>

<style>
  .head { display: flex; align-items: flex-end; gap: 0.9rem; min-width: 0; }
  .cover-slot { position: relative; flex: none; }
  .cover { position: relative; width: 6rem; height: 6rem; display: grid; place-items: center; padding: 0; overflow: hidden; border: 0; border-radius: 0.75rem; background: var(--raised); color: var(--faint); }
  .cover.empty { border: 2px dashed var(--line); background: var(--surface); }
  .cover.empty:hover:not(:disabled) { border-color: var(--accent); }
  .cover:disabled { opacity: 1; }
  .cover img { width: 100%; height: 100%; object-fit: cover; }
  .pen { position: absolute; right: 0.35rem; bottom: 0.35rem; width: 1.6rem; height: 1.6rem; display: grid; place-items: center; border-radius: 50%; background: rgb(0 0 0 / 0.55); color: white; }
  .remove { position: absolute; top: -0.45rem; right: -0.45rem; width: 1.7rem; height: 1.7rem; display: grid; place-items: center; border: 0; border-radius: 50%; background: var(--text); color: var(--bg); }
  .field { flex: 1; }
  .field > span { font-size: var(--t-12-8); font-weight: 700; color: var(--faint); letter-spacing: 0.04em; }
  .subtle { color: var(--faint); font-size: var(--t-14-4); }
  .editor-actions { justify-content: flex-end; }
</style>
