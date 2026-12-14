<script lang="ts">
  import { sayFailure } from '@plyr/next-core/plain-error';
  import { goto } from '$app/navigation';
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
  import { toast } from '$lib/toast.svelte';
  import { artistName } from '$lib/tracks';
  import { trackMoves } from '$lib/access/track-choice';
  import AccessPicker from '$lib/publishing/AccessPicker.svelte';
  import Loading from '$lib/ui/Loading.svelte';
  import EditorPanel from './EditorPanel.svelte';

  // an only-you track lives in the private space, where who can listen is all there is to change here
  let { account, rkey, returnTo }: { account: ReturnType<typeof auth.getAuth>; rkey: string; returnTo?: string } = $props();
  const pds = untrack(() => privateMusic(account));
  const did = untrack(() => account.did!);
  const close = $derived(returnTo ?? `/track/${encodeURIComponent(`${did}|${rkey}`)}`);
  let track = $state.raw<Track>();
  let loading = $state(true);
  let busy = $state(false);
  let checked = $state(false);
  let failure = $state('');
  let access = $state<AccessDraft>({ closed: true, ways: [] });
  let options = $state<UploadOptions>({ listed: true });
  const audience = $derived(audienceOf(access));
  let live = false;
  const current = () => live && auth.getAuth().rpc === account.rpc;

  onMount(() => {
    live = true;
    pds.track(rkey)
      .then(found => { if (current()) { track = found; if (!found) failure = 'couldn’t find this track.'; } })
      .catch(() => { if (current()) failure = 'could not load this track.'; })
      .finally(() => { if (current()) loading = false; });
    return () => { live = false; };
  });

  async function save(event: SubmitEvent) {
    event.preventDefault();
    if (!track || busy || audience === 'only-you') return;
    checked = true;
    failure = moveBlocked(account, 'only-you', audience) ?? (audience === 'supporters' ? accessProblem(access) : undefined) ?? '';
    if (failure) return;
    busy = true;
    try {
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
      if (current()) failure = sayFailure(error, 'could not change who can listen. try again.');
    } finally { if (current()) busy = false; }
  }
</script>

<EditorPanel title="edit track" {close} {busy}>
  {#if loading}
    <Loading label="loading track" inline />
  {:else if !track}
    <p role="alert" class="editor-error">{failure}</p>
  {:else}
    <form class="private" onsubmit={save}>
      <div class="head">
        {#if track.media.artwork?.url}<img src={track.media.artwork.url} alt="" width="64" height="64" />{/if}
        <b>{track.metadata.title}</b>
      </div>
      <AccessPicker bind:access bind:options artist={artistName(track)} title={track.metadata.title} cover={track.media.artwork?.url ?? undefined} disabled={busy} {checked} selling={false} />
      {#if failure}<p role="alert" class="editor-error">{failure}</p>{/if}
      <div class="editor-actions">
        {#if !busy}<a class="text-button" href={close}>cancel</a>{/if}
        <button class="text-button editor-save" type="submit" disabled={busy || audience === 'only-you'}>{busy ? 'saving…' : 'save'}</button>
      </div>
    </form>
  {/if}
</EditorPanel>

<style>
  .head { display: flex; align-items: center; gap: 0.8rem; min-width: 0; }
  .head img { width: 4rem; height: 4rem; border-radius: 0.6rem; object-fit: cover; flex: none; }
  .head b { font-size: var(--t-17-6); overflow-wrap: anywhere; }
  .editor-actions { justify-content: flex-end; }
</style>
