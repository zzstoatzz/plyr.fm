<script lang="ts">
  import { trackIdFromUri } from '@plyr/next-core/api';
  import { phaseWord, uploadPillItems } from '@plyr/next-core/publishing/upload-pill';
  import { sayFailure } from '@plyr/next-core/plain-error';
  import { uploadQueue } from '$lib/upload';
  import { toast } from '$lib/toast.svelte';

  let { jobs, disabled, edit }: { jobs: ReturnType<typeof uploadQueue.snapshot>; disabled: boolean; edit: (id: string) => void } = $props();
  const items = $derived(uploadPillItems(jobs));
</script>

{#if jobs.length}
  <section class="jobs" aria-live="polite">
    <h2>your uploads</h2>
    <ul aria-label="Upload queue">
      {#each jobs as job, index (job.id)}
        {@const item = items[index]}
        <li title={item.detail} aria-label={item.detail}>
          {#if item.state === 'done'}<span class="mark done">✓</span>
          {:else if item.state === 'problem'}<span class="mark problem">!</span>
          {:else}<span class="mark mini" class:paused={item.state === 'paused'} class:waiting={item.state === 'waiting'} style:--p="{Math.round((item.progress ?? 0) * 100)}%"></span>{/if}
          <span class="name" class:dim={item.state === 'waiting'}>{job.title}</span>
          {#if item.state === 'problem'}<span class="reason">{item.reason}</span>{:else}<span class="quiet" class:up={item.state === 'done'}>{phaseWord(job)}</span>{/if}
          {#if job.phase === 'done' && job.uri}<a class="text-button" href={`/track/${trackIdFromUri(job.uri)}`}>open</a>{/if}
          {#if uploadQueue.retryable(job.id)}<button class="text-button" onclick={() => void uploadQueue.retry(job.id).catch(failure => { toast.error(sayFailure(failure, 'couldn’t start it again. choose the file again below.')); })} {disabled}>try again</button>{/if}
          {#if job.phase === 'failed' && uploadQueue.editable(job.id)}<button class="text-button" onclick={() => edit(job.id)} {disabled}>fix</button>{/if}
          {#if uploadQueue.stoppable(job.id)}<button class="text-button" onclick={() => void uploadQueue.stop([job.id]).catch(() => {})}>stop</button>{/if}
        </li>
      {/each}
    </ul>
  </section>
{/if}

<style>
  .jobs { display: grid; gap: 0.35rem; }
  .jobs h2 { font-size: var(--t-15); color: var(--muted); }
  .jobs ul { margin: 0; padding: 0; list-style: none; display: grid; }
  .jobs li { display: flex; align-items: center; gap: 0.7rem; min-height: 2.75rem; padding: 0 0.25rem; border-bottom: 1px solid var(--line); }
  .mark { width: 1.1rem; height: 1.1rem; flex: none; display: grid; place-items: center; border-radius: 50%; font-size: var(--t-12); font-weight: 800; }
  .mark.done { color: var(--accent); }
  .mark.problem { background: #f2c078; color: #1a1205; }
  .mini { background: conic-gradient(var(--accent) var(--p), color-mix(in srgb, var(--text) 18%, transparent) 0); }
  .mini.paused, .mini.waiting { opacity: 0.45; }
  .name { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .name.dim, .quiet { color: var(--muted); }
  .quiet { white-space: nowrap; font-variant-numeric: tabular-nums; }
  .quiet.up { color: var(--accent); }
  .reason { color: light-dark(#a35f00, #f2c078); white-space: nowrap; }
  .text-button { flex: none; }
</style>
