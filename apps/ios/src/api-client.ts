import { createApi } from '@plyr/next-core/api';
import type { Crash } from './saved-crashes';
import { withoutBlocked } from '@plyr/next-core/blocked-accounts';
import { API_URL } from './config';
import { playListenerId } from './play-listener';
import { blockedSet } from './moderation/blocking';

/** answers about one thing asked for by name; the screen showing it decides what a block means there */
const UNFILTERED = new Set(['track', 'playback', 'trackWaveform', 'artist', 'artistMetrics', 'recordPlay', 'reportPlaybackProblem', 'sendPlaybackProblem', 'awaitRecord', 'stats', 'statsOverview', 'statsPeople', 'atlas']);

/** the appview client, with whatever accounts the listener blocked taken out of every list it returns */
function filtered<T extends Record<string, unknown>>(client: T): T {
  return Object.fromEntries(Object.entries(client).map(([name, call]) => [name,
    typeof call !== 'function' || UNFILTERED.has(name) ? call
      : (...args: unknown[]) => {
        const result = call(...args);
        return result instanceof Promise ? result.then(value => withoutBlocked(value, blockedSet())) : result;
      }])) as T;
}

export const api = filtered(createApi(API_URL, playListenerId));

/** Rejects when the report doesn't arrive, so the phone can keep it and try again. */
export async function reportCrash(crash: Crash) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 10_000);
  try {
    const response = await fetch(`${API_URL}/xrpc/fm.plyr.unspecced.reportPlaybackProblem`, {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ ...crash, stage: 'crash' }), signal: controller.signal,
    });
    if (!response.ok) throw new Error(`crash report refused (${response.status})`);
  } finally { clearTimeout(timer); }
}
