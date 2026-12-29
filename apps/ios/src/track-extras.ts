import { createKeyedCache } from '@plyr/next-core/keyed-cache';
import { mentionRows } from '@plyr/next-core/track-mentions';
import { api } from './api-client';

/** An artist's public profile, for buy and support links. An artist can change those, so look again after a few minutes. */
export const sellers = createKeyedCache(did => api.artist(did), { freshFor: 5 * 60_000 });

/** Who bought each track, from store receipts. A new purchase shows within a few minutes. */
export const trackBuyers = createKeyedCache(id => api.trackBuyers(id), { freshFor: 5 * 60_000 });

/** Who mentioned each track in other apps (teal.fm plays, bluesky posts), with names. A new one shows within a few minutes; the last answer stays up meanwhile. */
export const trackMentions = createKeyedCache(async id => mentionRows(await api.trackMentions(id)), { freshFor: 60_000 });
