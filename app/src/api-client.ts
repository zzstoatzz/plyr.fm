import { createApi } from '@plyr/next-core/api';
import { withoutBlocked } from '@plyr/next-core/blocked-accounts';
import { API_URL } from './config';
import { playListenerId } from './play-listener';
import { blockedSet } from './moderation/blocking';

/** answers about one thing asked for by name; the screen showing it decides what a block means there */
const UNFILTERED = new Set(['track', 'playback', 'trackWaveform', 'artist', 'artistMetrics', 'recordPlay', 'reportPlaybackProblem', 'awaitRecord', 'stats', 'statsOverview', 'statsPeople', 'atlas']);

/** the appview client, with whatever accounts the listener blocked taken out of every list it returns */
function filtered<T extends Record<string, unknown>>(client: T): T {
  return Object.fromEntries(Object.entries(client).map(([name, call]) => [name,
    typeof call !== 'function' || UNFILTERED.has(name) ? call
      : (...args: unknown[]) => {
        const result = call(...args);
        return result instanceof Promise ? result.then(value => withoutBlocked(value, blockedSet())) : result;
      }])) as T;
}

import { fixtureApi } from './sim-fixture-repo';
export const api = filtered(fixtureApi(createApi(API_URL, playListenerId)));
