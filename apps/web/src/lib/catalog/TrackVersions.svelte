<script lang="ts">
  import { onDestroy } from 'svelte';
  import { sayFailure } from '@plyr/next-core/plain-error';
  import { pointAtVersion, readTrackVersions, versionFile, type TrackVersion, type TrackVersions } from '@plyr/next-core/publishing/track-versions';
  import type { auth } from '$lib/auth';
  import { authConfig } from '$lib/auth-config';
  import { fileSize } from '@plyr/next-core/file-size';
  import { createPds } from '$lib/pds';
  import { player } from '$lib/player.svelte';
  import { toast } from '$lib/toast.svelte';
  import { clock } from '$lib/tracks';
  import Icon from '$lib/ui/Icon.svelte';
  import Sheet from '$lib/ui/Sheet.svelte';
  import { uploadQueue } from '$lib/upload';
  import { uploadActivity } from '$lib/upload-activity.svelte';

  // The audio a track of yours has had: hear an earlier one, put it back. Shows nothing until there is one.
  let { uri, title, cover, account, disabled = false, onrestored }: {
    uri: string; title: string; cover?: string; account: ReturnType<typeof auth.getAuth>; disabled?: boolean;
    /** the track's record changed */ onrestored: (version: TrackVersion) => void | Promise<void>;
  } = $props();
  let sheet = $state<Sheet>();
  let audio = $state<HTMLAudioElement>();
  let kept = $state.raw<TrackVersions>();
  /** the version in the player here, and whether it's sounding */
  let heard = $state<number>();
  let playing = $state(false);
  let restoring = $state<number>();
  /** one going back up in the background */
  let job = $state.raw<{ id: string; version: TrackVersion }>();
  let failure = $state('');
  let live = true;
  onDestroy(() => { live = false; });

  async function load() {
    if (!account.agent || !account.uploadStorage) return;
    // the list is an extra: the editor is whole without it
    const found = await readTrackVersions(authConfig, account.agent, uri).catch(() => undefined);
    if (live && found) kept = found;
  }
  $effect(() => { void uri; void load(); });
  $effect(() => {
    const state = uploadActivity.jobs.find(item => item.id === job?.id)?.phase;
    if (state !== 'done' && state !== 'failed') return;
    const version = job?.version;
    job = undefined;
    if (state === 'done' && version) void changed(version);
  });

  async function changed(version: TrackVersion) {
    await onrestored(version);
    await load();
  }

  function press(version: TrackVersion) {
    if (!audio) return;
    if (heard === version.id && !audio.paused) return audio.pause();
    if (player.playing) player.toggle();
    failure = '';
    if (heard !== version.id) { heard = version.id; audio.src = version.url; }
    void audio.play().catch(error => {
      // the next press on another version cuts this one off
      if ((error as Error).name !== 'AbortError' && live && heard === version.id) { failure = 'could not play that version.'; heard = undefined; }
    });
  }

  async function restore(version: TrackVersion) {
    if (restoring !== undefined || !account.agent || !account.did) return;
    restoring = version.id;
    failure = '';
    audio?.pause();
    try {
      const pointed = await pointAtVersion(version, account.agent, account.did);
      if (pointed) {
        await createPds(account).replaceTrackAudio(uri, pointed);
        await changed(version);
        if (live) sheet?.close();
        toast.add(`version ${version.number} is back.`, 'success');
      } else {
        const { bytes, name, type } = await versionFile(version, title);
        job = { id: await uploadQueue.replaceAudio(uri, new File([bytes], name, { type }), title, cover), version };
        if (live) sheet?.close();
        toast.add(`putting version ${version.number} back. the track plays its current audio until it’s ready.`, 'success');
      }
    } catch (error) {
      if (live) failure = sayFailure(error, 'could not put that version back.');
    } finally { if (live) restoring = undefined; }
  }

  function when(ms: number) {
    const date = new Date(ms), year = date.getFullYear() === new Date().getFullYear() ? undefined : 'numeric' as const;
    return date.toLocaleString('en-US', { month: 'short', day: 'numeric', year, hour: 'numeric', minute: '2-digit' });
  }
  const facts = (version: TrackVersion) => [
    version.durationSeconds ? clock(version.durationSeconds) : undefined, version.fileType.toUpperCase(), version.sizeBytes ? fileSize(version.sizeBytes) : undefined
  ].filter(Boolean).join(' · ');
</script>

{#if kept && kept.versions.length > 1}
  <button type="button" class="chip" {disabled} onclick={() => sheet?.show()}><Icon name="clock" size={15} />{kept.versions.length} versions</button>
  <Sheet bind:this={sheet} title="versions" subtitle={title} busy={restoring !== undefined} onclose={() => audio?.pause()}>
    <ul>
      {#each kept.versions as version (version.id)}
        {@const on = heard === version.id && playing}
        <li class:now={version.current}>
          <button type="button" class="play" aria-label={`${on ? 'pause' : 'play'} version ${version.number}`} onclick={() => press(version)}><Icon name={on ? 'pause' : 'play'} size={16} /></button>
          <div class="what"><b>version {version.number}</b>{#if version.since}<small>{when(version.since)}</small>{/if}<small>{facts(version)}</small></div>
          {#if version.current}<span class="live">now</span>
          {:else}<button type="button" class="restore" disabled={restoring !== undefined || job !== undefined} aria-label={`restore version ${version.number}`} onclick={() => restore(version)}>{restoring === version.id ? 'restoring…' : 'restore'}</button>{/if}
        </li>
      {/each}
    </ul>
    {#if failure}<p role="alert" class="problem">{failure}</p>{/if}
    <p>only you see this list. restoring keeps the link, likes and comments, and the audio you had stays here.{#if kept.usedBytes && kept.roomBytes}{' '}the older versions of all your tracks take up {fileSize(kept.usedBytes)} of {fileSize(kept.roomBytes)}. past that, the oldest go.{/if}</p>
  </Sheet>
  <audio bind:this={audio} preload="none" onplay={() => { playing = true; }} onpause={() => { playing = false; }} onended={() => { playing = false; }}></audio>
{/if}

<style>
  .chip { display: inline-flex; align-items: center; gap: 0.35rem; min-height: 2rem; padding: 0.3rem 0.8rem; border: 0; border-radius: 999px; background: color-mix(in srgb, var(--raised) 85%, transparent); color: var(--text); font-size: var(--t-13-6); font-weight: 700; }
  .chip:hover:not(:disabled) { background: var(--hover); }
  ul { list-style: none; margin: 0; padding: 0 0.6rem; overflow-y: auto; display: grid; gap: 0.15rem; }
  li { display: flex; align-items: center; gap: 0.75rem; padding: 0.55rem 0.65rem; border-radius: 0.8rem; }
  li.now { background: var(--raised); }
  .play { flex: none; display: grid; place-items: center; width: 2.75rem; height: 2.75rem; border: 0; border-radius: 50%; background: color-mix(in srgb, var(--accent) 16%, transparent); color: var(--accent); }
  .what { flex: 1; min-width: 0; display: grid; gap: 0.1rem; }
  small { color: var(--faint); font-size: var(--t-12-8); font-variant-numeric: tabular-nums; }
  .live { flex: none; padding-right: 0.6rem; color: var(--accent); font-size: var(--t-12-8); font-weight: 650; }
  .restore { flex: none; min-height: 2.75rem; padding: 0 0.95rem; border: 1px solid var(--line); border-radius: 999px; background: none; color: var(--text); font-weight: 650; font-size: var(--t-13-6); }
  .restore:hover:not(:disabled) { background: var(--hover); }
  p { margin: 0; padding: 0.8rem 1.25rem 0.35rem; color: var(--faint); font-size: var(--t-13-6); line-height: 1.45; }
  .problem { color: var(--danger); }
</style>
