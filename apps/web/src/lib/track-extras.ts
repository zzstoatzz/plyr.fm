import { createKeyedCache } from '@plyr/next-core/keyed-cache';
import { createTrackAlbums } from '@plyr/next-core/catalog/track-album';
import { api } from './api';

// Kept for the session so now playing shows a track's tags and buy link the moment it opens again.

/** Lists carry no tags; the track read does. */
export const trackTags = createKeyedCache(async id => (await api.track(id)).metadata.tags ?? [], { freshFor: 10 * 60_000 });

// An artist can change their buy links, so look again after a few minutes.
export const sellers = createKeyedCache(did => api.artist(did), { freshFor: 5 * 60_000 });

/** The album each track names; one lookup shared with the iOS app (core/catalog/track-album). */
export const trackAlbums = createTrackAlbums(async did => (await api.albums(did, { limit: 100 })).data);

/** Who bought each track, from store receipts. A new purchase shows within a few minutes. */
export const trackBuyers = createKeyedCache(id => api.trackBuyers(id), { freshFor: 5 * 60_000 });

/** Other apps' records that point at each track (teal.fm plays, bluesky posts); the api keeps them an hour. */
export const trackMentions = createKeyedCache(id => api.trackMentions(id), { freshFor: 30 * 60_000 });
