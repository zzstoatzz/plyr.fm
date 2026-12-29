import { createKeyedCache } from '@plyr/next-core/keyed-cache';
import { mentionRows } from '@plyr/next-core/track-mentions';
import { createTrackAlbums } from '@plyr/next-core/catalog/track-album';
import { api } from './api';

// Kept for the session so now playing shows a track's buy link the moment it opens again.

// An artist can change their buy links, so look again after a few minutes.
export const sellers = createKeyedCache(did => api.artist(did), { freshFor: 5 * 60_000 });

/** The album each track names; one lookup shared with the iOS app (core/catalog/track-album). */
export const trackAlbums = createTrackAlbums(async did => (await api.albums(did, { limit: 100 })).data);

/** Who bought each track, from store receipts. A new purchase shows within a few minutes. */
export const trackBuyers = createKeyedCache(id => api.trackBuyers(id), { freshFor: 5 * 60_000 });

/** Who mentioned each track in other apps (teal.fm plays, bluesky posts), with names. A new one shows within a few minutes; the last answer stays up meanwhile. */
export const trackMentions = createKeyedCache(async id => mentionRows(await api.trackMentions(id)), { freshFor: 60_000 });
