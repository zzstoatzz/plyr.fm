// @ts-nocheck: plain JS shipped to Cloudflare as-is (no bundler step); tests/link-preview.test.ts covers it
// Link previews for a static app. next web is a single-page app, so the HTML for
// /track/123 is the same empty shell for every track and a link pasted into
// bluesky, discord, slack or imessage would unfurl as a bare "plyr.fm". This is
// the Cloudflare Pages worker (built to `build/_worker.js`) that, for link
// unfurlers only, reads the appview and writes the page's title, Open Graph and
// twitter tags into that shell. People in a browser get the static file
// untouched, so the app never waits on it. It also serves `/oembed`, which
// embed services (iframely and friends) discover from those tags.
//
// Only the routes in `_routes.json` reach this worker; everything else is served
// straight from the static assets.

import { APP_LINKS } from './app-links.js';
import { withFirstScreen } from './first-screen.js';

const SITE_NAME = 'plyr.fm';
const SITE_DESCRIPTION = 'an audio app for independent artists and the people who listen to them';
const API_TIMEOUT_MS = 6_000;
const API_CACHE_SECONDS = 300;
const ADULT_LABELS = new Set(['sexual', 'porn', 'nudity']);
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// production's playlist ids (uuids) → their records, snapshotted from prod's
// /lists/by-uri on 2026-11-21 for every playlist next indexes. scripts/build-edge.mjs
// fills it from edge/legacy-playlists.json.
const LEGACY_PLAYLISTS = /* legacy-playlists */ {};

// A browser navigation sends Sec-Fetch-Mode: navigate; unfurlers send no
// Sec-Fetch headers. Some unfurlers drive a headless browser, so their user
// agent still sends them to the preview path.
const UNFURLER = /bot|crawl|spider|slurp|facebookexternalhit|facebot|embedly|iframely|cardyb|bluesky|discord|slack|telegram|whatsapp|signal|mastodon|pleroma|akkoma|misskey|skype|linkedin|pinterest|vkshare|redditbot|preview|headless|lighthouse/i;

// a scraper that opened every combination of the home page's tags through ~87,000
// rotating addresses, so its name is the only thing to refuse it by
const TURNED_AWAY = /^Lightpanda\//;

export function wantsPreview(request) {
  if (request.method !== 'GET' && request.method !== 'HEAD') return false;
  const ua = request.headers.get('user-agent') || '';
  if (UNFURLER.test(ua)) return true;
  return request.headers.get('sec-fetch-mode') !== 'navigate';
}

/** production's album slug (backend/utilities/slugs.py), to resolve /u/{handle}/album/{slug} links */
export function slugify(text, maxLength = 100) {
  let slug = (text || '')
    .normalize('NFKD')
    .replace(/[^\x00-\x7f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9\s-]/g, '')
    .replace(/\s+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-+|-+$/g, '');
  if (slug.length > maxLength) {
    slug = slug.slice(0, maxLength);
    const hyphen = slug.lastIndexOf('-');
    if (hyphen > 0) slug = slug.slice(0, hyphen);
  }
  return slug;
}

/** next keeps 64 graphemes of an over-long album name, so an old link's slug only starts with it */
export const albumSlugMatches = (name, slug) => slugify(name) === slug || ([...new Intl.Segmenter().segment(name || '')].length === 64 && slug.startsWith(slugify(name)) && slugify(name) !== '');
// the same as packages/core/src/site-paths.ts: a DID keeps its colons
const pathPart = (value) => encodeURIComponent(value).replaceAll('%3A', ':');
const decode = (segment) => { try { return decodeURIComponent(segment); } catch { return segment; } };

/** pages whose picture is drawn when a link to them is read */
const DRAWN = new Set(['track', 'album', 'playlist', 'artist', 'tag', 'jam', 'radio', 'icon-pack']);

/** the page a path names, or null for pages without their own preview */
export function route(pathname) {
  const parts = pathname.replace(/\/+$/, '').split('/').slice(1).map(decode);
  const [kind, a, b, c] = parts;
  if (parts.length === 0) return { kind: 'home' };
  if (kind === 'atlas' && parts.length === 1) return { kind: 'atlas' };
  if (kind === 'app' && parts.length === 1) return { kind: 'app' };
  if (kind === 'radio' && parts.length <= 2) return { kind: 'radio', station: a || null };
  if (kind === 'track' && a && parts.length === 2) return { kind: 'track', id: a };
  if (kind === 'album' && a && parts.length === 2) return { kind: 'album', id: a };
  if (kind === 'playlist' && a && UUID.test(a) && parts.length === 2) return { kind: 'legacy-playlist', id: a };
  if (kind === 'playlist' && a && parts.length === 2) return a === 'new' || a.includes('|') ? null : { kind: 'playlist', id: a }; // did|rkey = only you
  if (kind === 'tag' && a && parts.length === 2) return { kind: 'tag', name: a };
  if (kind === 'jam' && a && parts.length === 2) return { kind: 'jam', room: a };
  if (kind === 'u' && a && parts.length === 2) return { kind: 'artist', actor: a };
  if (kind === 'u' && a && b === 'album' && c && parts.length === 4) return { kind: 'legacy-album', actor: a, slug: c };
  if (kind === 'embed' && a === 'playlist' && b && UUID.test(b) && parts.length === 3) return { kind: 'legacy-playlist', id: b, embed: true };
  if (kind === 'embed' && a === 'album' && b && c && parts.length === 4) return { kind: 'legacy-album', actor: b, slug: c, embed: true };
  if (kind === 'icon-packs' && b && parts.length === 3 && /^did:(?:plc|web):[A-Za-z0-9._:%-]+$/.test(a) && /^[A-Za-z0-9._:~-]{1,512}$/.test(b)) return { kind: 'icon-pack', did: a, rkey: b };
  // a page's picture is at its own path: /og/track/1667.jpg, /og/radio/loved.jpg
  if (kind === 'og' && /\.jpg$/.test(pathname) && DRAWN.has(route(pathname.slice(3, -4))?.kind)) return { kind: 'og', path: pathname.slice(3, -4) };
  return null;
}

// production pages next folded into others. Old links, bookmarks and search
// results land on the page that does that job now instead of a 404.
const MOVED = [
  [/^\/u\/([^/]+)\/liked$/, (_, actor) => `/u/${actor}`],
  [/^\/liked\/([^/]+)$/, (_, actor) => `/u/${actor}`],
  [/^\/(?:for-you|activity)$/, () => '/'],
  [/^\/record$/, () => '/upload'],
  [/^\/costs$/, () => '/stats'],
  [/^\/profile\/setup$/, () => '/edit-profile'],
  [/^\/portal\/manage$/, () => '/portal']
];

/** where an old production path lives now, or null */
export function movedPath(pathname) {
  const path = pathname.replace(/\/+$/, '') || '/';
  for (const [pattern, target] of MOVED) {
    const match = pattern.exec(path);
    if (match) return target(...match);
  }
  return null;
}

/** an `/at/<at-uri>` link (production's at-uri resolver) as the next page for that record */
export async function atUriPath(pathname, api) {
  const raw = decode(pathname.replace(/^\/at\/?/, '')).replace(/^at:/, '').replace(/^:?\/{0,2}/, '');
  const [authority, collection, rkey] = raw.split('/');
  if (!authority?.startsWith('did:') && !authority?.includes('.')) return '/';
  if (!collection) return `/u/${authority}`;
  if (!rkey) return '/';
  const uri = `at://${authority}/${collection}/${rkey}`;
  if (collection.endsWith('.track')) return `/track/${idFromUri('trk_', uri)}`;
  if (collection.endsWith('.list')) return (await api.album(idFromUri('alb_', uri))) ? `/album/${idFromUri('alb_', uri)}` : `/playlist/${idFromUri('pls_', uri)}`;
  return `/u/${authority}`;
}

const AI_TRAINING = ['GPTBot', 'ClaudeBot', 'CCBot', 'Google-Extended', 'Applebot-Extended', 'anthropic-ai', 'Bytespider'];
const PRIVATE_PAGES = ['/portal', '/notifications', '/settings', '/library', '/liked', '/upload', '/edit-profile', '/edit-track', '/create-album', '/get-paid', '/login', '/queue', '/oauth', '/private', '/moderation', '/embed'];

/** search engines index plyr.fm itself; every other host (next., previews) stays out of results */
export function robots(origin) {
  if (new URL(origin).hostname !== 'plyr.fm') return 'User-agent: *\nDisallow: /\n';
  return [
    ...AI_TRAINING.map(agent => `User-agent: ${agent}\nDisallow: /\n`),
    'User-agent: *',
    'Allow: /',
    ...PRIVATE_PAGES.map(path => `Disallow: ${path}`),
    // every combination of tags is one more page; one tag at a time is enough to find everything
    'Disallow: /*tag=*&tag=',
    '',
    `Sitemap: ${origin}/sitemap.xml`,
    ''
  ].join('\n');
}

const LLMS_TXT = /* llms-txt */ '';

/** llms.txt (llmstxt.org) for this host: `edge/llms.txt` with its `{origin}` and `{api}` filled in */
export const llmsTxt = (origin, apiOrigin, template = LLMS_TXT) => template.replaceAll('{origin}', origin).replaceAll('{api}', apiOrigin);

const SITEMAP_PAGES = 20;
const xmlEscape = (text) => text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

/** the public catalog's tracks and artists, newest first, for search engines */
export async function sitemap(origin, api) {
  const entries = new Map([['/', null], ['/radio', null], ['/atlas', null], ['/stats', null], ['/app', null], ['/terms', null], ['/privacy', null]]);
  let cursor;
  for (let page = 0; page < SITEMAP_PAGES; page++) {
    const result = await api.tracks(cursor);
    for (const track of result?.data ?? []) {
      if (track.access?.visibility !== 'public') continue;
      const updated = track.metadata?.created_at?.slice(0, 10) ?? null;
      entries.set(`/track/${track.id}`, updated);
      const artist = `/u/${track.artist?.profile?.handle || track.artist?.did}`;
      if (!entries.has(artist)) entries.set(artist, updated);
    }
    cursor = result?.next_cursor;
    if (!result?.has_more || !cursor) break;
  }
  const urls = [...entries].map(([path, updated]) =>
    `  <url><loc>${xmlEscape(origin + path)}</loc>${updated ? `<lastmod>${updated}</lastmod>` : ''}</url>`);
  return `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${urls.join('\n')}\n</urlset>\n`;
}

/** reads the appview's `fm.plyr.unspecced.*` methods; null on any miss */
export function createApi(origin, fetcher = fetch) {
  const get = async (method, params) => {
    const url = new URL(`${origin}/xrpc/fm.plyr.unspecced.${method}`);
    for (const [key, value] of Object.entries(params)) url.searchParams.set(key, value);
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), API_TIMEOUT_MS);
    try {
      const response = await fetcher(url.href, {
        signal: controller.signal,
        headers: { accept: 'application/json' },
        cf: { cacheTtl: API_CACHE_SECONDS, cacheEverything: true }
      });
      return response.ok ? await response.json() : null;
    } catch {
      return null;
    } finally {
      clearTimeout(timer);
    }
  };
  return {
    track: (id) => get('getTrack', /^[1-9][0-9]*$/.test(id) ? { legacyId: id } : { uri: uriFromId(id) }),
    artist: (actor) => get('getArtist', { actor }),
    artistMetrics: (actor) => get('getArtistMetrics', { actor }),
    albums: (artistDid) => get('listAlbums', { artistDid, limit: '100' }),
    album: (id) => get('getAlbum', { uri: uriFromId(id) }),
    playlist: (id) => get('getPlaylist', { uri: uriFromId(id) }),
    artistTracks: (artistDid) => get('listTracks', { artistDid, limit: '100' }),
    taggedTracks: (tag) => get('listTracks', { tag, limit: '100' }),
    tags: () => get('getTags', { limit: '100' }),
    waveform: (uri) => get('getTrackWaveform', { uri }),
    iconPack: async (uri) => (readIconPack ? readIconPack(uri, AbortSignal.timeout(API_TIMEOUT_MS)).catch(() => null) : null),
    tracks: (cursor) => get('listTracks', cursor ? { limit: '100', cursor } : { limit: '100' }),
    radioStations: () => get('getRadioStations', {})
  };
}

// ids: `trk_<plc id>.<rkey>` or prefix + base64url(uri); must match packages/core/src/record-ids.ts
const SHORT_COLLECTION = { trk_: 'fm.plyr.track', alb_: 'fm.plyr.list', pls_: 'fm.plyr.list' };
const SHORT_URI = /^at:\/\/did:plc:([a-z2-7]{24})\/([a-z.]+)\/(?!\.\.?$)([A-Za-z0-9._~-]{1,512})$/;
const SHORT_ID = /^(trk_|alb_|pls_)([a-z2-7]{24})\.(?!\.\.?$)([A-Za-z0-9._~-]{1,512})$/;
export function idFromUri(prefix, uri) {
  const short = SHORT_URI.exec(uri);
  if (short && short[2] === SHORT_COLLECTION[prefix]) return `${prefix}${short[1]}.${short[3]}`;
  return prefix + btoa(String.fromCharCode(...new TextEncoder().encode(uri))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}
export function uriFromId(id) {
  const short = SHORT_ID.exec(id);
  if (short) return `at://did:plc:${short[2]}/${SHORT_COLLECTION[short[1]]}/${short[3]}`;
  const payload = /^(?:trk|alb|pls)_([A-Za-z0-9_-]+)$/.exec(id)?.[1];
  try {
    const uri = payload && new TextDecoder('utf-8', { fatal: true }).decode(Uint8Array.from(atob(payload.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - (payload.length % 4)) % 4)), (ch) => ch.charCodeAt(0)));
    return uri?.startsWith('at://') ? uri : id;
  } catch { return id; }
}
export const canonicalId = (id) => (/^(trk|alb|pls)_/.test(id) && uriFromId(id) !== id ? idFromUri(id.slice(0, 4), uriFromId(id)) : id);
const isAdult = (track) =>
  [track.moderation?.self_labels, track.moderation?.operator_labels].some((labels) => labels?.some((label) => ADULT_LABELS.has(label)));

// plays for anyone with the link: the same rule as isOpen in packages/core/src/access/policy.ts
const isOpen = (track) => ['public', 'unlisted'].includes(track.access?.visibility) && !track.access.gate && !track.access.space_uri;

const embeddable = (track) => isOpen(track) && !isAdult(track);

// the file Messages and others play inside the preview. ours first, wherever it's kept: uploads since
// the 2026-12 switch are on media.plyr.fm, older ones on audio.plyr.fm or behind api.plyr.fm.
// a page never names the file of a track whose artist turned downloads off
function previewAudio(track) {
  if (!embeddable(track) || ['off', 'supporters'].includes(track.access.download_policy)) return null;
  const files = (track.media?.origins || []).filter((o) => o.url.startsWith('https://'));
  return files.find((o) => /^https:\/\/(audio|media|api)\.plyr\.fm\//.test(o.url)) || files[0] || null;
}

// the same rule as packages/core/src/artist-name.ts, which this unbundled file can't import
export function artistName(track) {
  const { did, profile } = track.artist;
  const name = profile.display_name?.trim();
  if (name && name.toLowerCase() !== profile.handle?.toLowerCase() && name !== did) return name;
  return track.metadata.artist_name?.trim() || profile.handle || did;
}

const plural = (count, noun) => `${count} ${noun}${count === 1 ? '' : 's'}`;

function duration(seconds) {
  if (!seconds || seconds < 1) return null;
  const s = Math.round(seconds);
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const rest = String(s % 60).padStart(2, '0');
  return h ? `${h}:${String(m).padStart(2, '0')}:${rest}` : `${m}:${rest}`;
}

/** how long a whole list runs: "6 hr 3 min" */
function listDuration(list) {
  const minutes = Math.round((list.members || []).reduce((sum, member) => sum + (member.track?.metadata?.duration_seconds || 0), 0) / 60);
  if (!minutes) return null;
  const hours = Math.floor(minutes / 60);
  return [hours ? `${hours} hr` : null, minutes % 60 ? `${minutes % 60} min` : null].filter(Boolean).join(' ');
}

/** the first `most` characters of what someone wrote, on one line */
function short(text, most) {
  const line = (text || '').replace(/\s+/g, ' ').trim();
  const letters = [...line];
  return letters.length > most ? `${letters.slice(0, most - 1).join('').trimEnd()}…` : line;
}

// what a picture may show of a track: its cover, or its sound (edge/cards.js) when it has none
const artOf = (track) => ({ url: isAdult(track) ? null : track.media?.artwork?.url || null, track: track.record?.uri || null });
// someone else's link never shows a track its artist kept out of lists, or one flagged as someone else's work
const showable = (track) => track?.access?.visibility === 'public' && !isAdult(track) && !track.moderation?.operator_labels?.includes('copyright-violation');
const coverKey = (track) => track.media?.artwork?.url || track.record?.uri;

/** up to four different covers from `tracks`, without the one already in front */
function inside(tracks, front) {
  const seen = new Set([front]);
  return tracks.filter((track) => showable(track) && !seen.has(coverKey(track)) && seen.add(coverKey(track))).slice(0, 4).map(artOf);
}

const homePicture = (origin) => ({ url: `${origin}/previews/home.jpg`, type: 'image/jpeg', width: 1200, height: 630 });
const drawnPicture = (origin, path) => ({ url: `${origin}/og${path}.jpg`, type: 'image/jpeg', width: 1200, height: 630 });
/** the color an artist picked; it shows on a card without art */
const accentOf = async (api, did) => (await api.artist(did))?.look?.accent ?? null;

/**
 * What a card for this page shows, or a redirect for an old production link.
 * Returns null when the page has nothing of its own to show (the static
 * site-wide card then stands). `picture` answers what edge/draw.js draws for
 * it, and is only asked for when the picture itself is.
 */
export async function preview(url, api, legacyPlaylists = LEGACY_PLAYLISTS) {
  const page = route(url.pathname);
  if (!page) return null;
  const origin = url.origin;

  if (page.kind === 'track') {
    const track = await api.track(page.id);
    if (!track || track.access?.visibility === 'private') return null;
    const artist = artistName(track);
    const path = `/track/${track.legacy_id || track.id}`;
    const length = duration(track.metadata.duration_seconds);
    const audio = previewAudio(track);
    return {
      type: 'music.song',
      title: `${track.metadata.title} by ${artist}`,
      description: ['track', length, track.metadata.album ? `on ${track.metadata.album}` : null].filter(Boolean).join(' · '),
      url: origin + path,
      image: drawnPicture(origin, path),
      imageAlt: `${track.metadata.title} by ${artist}`,
      picture: async () => {
        const art = artOf(track), theirs = await accentOf(api, track.artist.did);
        if (art.url) return { scene: { kind: 'stack', front: art }, ground: art.url, accent: theirs };
        return { scene: { kind: 'wave', track: art.track, face: { url: track.artist.profile.avatar_url } }, accent: theirs };
      },
      audio: audio ? { url: audio.url, type: audio.media_type?.includes('/') ? audio.media_type : `audio/${audio.media_type || 'mpeg'}` } : null,
      author: { name: artist, url: `${origin}/u/${track.artist.profile.handle || track.artist.did}` },
      music: { duration: track.metadata.duration_seconds },
      oembed: embeddable(track) ? origin + path : null,
      at: { canonical: track.record?.uri, author: `at://${track.artist.did}` }
    };
  }

  if (page.kind === 'artist') {
    const [artist, metrics] = await Promise.all([api.artist(page.actor), api.artistMetrics(page.actor)]);
    if (!artist) return null;
    const name = artist.display_name || artist.handle;
    const tracks = metrics?.totals?.tracks;
    return {
      type: 'profile',
      title: name,
      description: [short(artist.bio, 140), tracks ? `${plural(tracks, 'track')} on ${SITE_NAME}` : `listening on ${SITE_NAME}`].filter(Boolean).join(' · '),
      url: `${origin}/u/${artist.handle}`,
      image: drawnPicture(origin, `/u/${pathPart(artist.did)}`),
      imageAlt: name,
      picture: async () => {
        const theirs = tracks ? ((await api.artistTracks(artist.did))?.data ?? []).filter((track) => track.artist?.did === artist.did && track.media?.artwork?.url) : [];
        return { scene: { kind: 'stack', round: true, size: 430, front: { url: artist.avatar_url }, behind: inside(theirs) }, ground: artist.avatar_url, accent: artist.look?.accent ?? null };
      },
      author: { name, url: `${origin}/u/${artist.handle}` },
      oembed: tracks ? `${origin}/u/${artist.handle}` : null,
      at: { author: `at://${artist.did}` }
    };
  }

  if (page.kind === 'legacy-album') {
    const artist = await api.artist(page.actor);
    if (!artist) return null;
    const albums = await api.albums(artist.did);
    const album = albums?.data?.find((list) => albumSlugMatches(list.metadata?.name, page.slug));
    return album ? { redirect: `${origin}${page.embed ? '/embed' : ''}/album/${album.id}${url.search}` } : albums ? { redirect: `${origin}${page.embed ? '/embed' : ''}/u/${artist.handle || artist.did}` } : null;
  }

  if (page.kind === 'legacy-playlist') {
    const uri = Object.hasOwn(legacyPlaylists, page.id) ? legacyPlaylists[page.id] : null;
    return uri ? { redirect: `${origin}${page.embed ? '/embed' : ''}/playlist/${idFromUri('pls_', uri)}${url.search}` } : null;
  }

  if (page.kind === 'album' || page.kind === 'playlist') {
    const list = await (page.kind === 'album' ? api.album(page.id) : api.playlist(page.id));
    if (!list) return null;
    const name = list.metadata?.name || page.kind;
    const owner = list.owner?.profile?.display_name || list.owner?.profile?.handle || 'someone';
    const count = list.metrics?.available_count ?? list.members?.length ?? 0;
    return {
      type: page.kind === 'album' ? 'music.album' : 'music.playlist',
      title: `${name} by ${owner}`,
      description: [page.kind, count ? plural(count, 'track') : 'nothing in it yet', count ? listDuration(list) : null].filter(Boolean).join(' · '),
      url: `${origin}/${page.kind}/${list.id}`,
      image: drawnPicture(origin, `/${page.kind}/${list.id}`),
      imageAlt: `${name} by ${owner}`,
      picture: async () => {
        const tracks = (list.members || []).map((member) => member.track).filter(Boolean), own = list.media?.artwork?.url;
        // an album that's for sale is all closed tracks, and its page shows their covers to everyone
        const first = tracks.find(showable) ?? tracks.find((track) => !['private', 'unlisted'].includes(track.access?.visibility) && !isAdult(track));
        const front = own ? { url: own } : first && artOf(first);
        const theirs = await accentOf(api, list.owner?.did);
        if (!front) return { scene: { kind: 'rings' }, accent: theirs };
        return { scene: { kind: 'stack', front, behind: page.kind === 'playlist' ? inside(tracks, own || coverKey(first)) : [] }, ground: front.url, accent: theirs };
      },
      author: { name: owner, url: `${origin}/u/${list.owner?.profile?.handle || list.owner?.did}` },
      oembed: count ? `${origin}/${page.kind}/${list.id}` : null,
      at: { canonical: list.record?.uri, author: list.owner?.did ? `at://${list.owner.did}` : null }
    };
  }

  if (page.kind === 'home') {
    return {
      type: 'website',
      title: SITE_NAME,
      description: SITE_DESCRIPTION,
      url: `${origin}/`,
      image: homePicture(origin),
      imageAlt: SITE_NAME
    };
  }

  if (page.kind === 'app') {
    return { type: 'website', title: `get ${SITE_NAME}`, description: 'on iPhone, Mac, Linux and the web, with Windows and Android coming soon', url: `${origin}/app`, image: { ...homePicture(origin), url: `${origin}/previews/app.jpg` }, imageAlt: `${SITE_NAME} playing on an iPhone` };
  }

  if (page.kind === 'atlas') {
    const image = { url: `${origin}/previews/atlas.jpg`, type: 'image/jpeg', width: 1200, height: 630 }; // refresh: bun run atlas:preview
    const alt = `the ${SITE_NAME} atlas: tracks grouped into glowing neighborhoods by how they sound`;
    return { type: 'website', title: `the ${SITE_NAME} atlas`, description: 'the catalog, mapped by sound. zoom in and select a track to play it.', url: `${origin}/atlas`, image, imageAlt: alt };
  }

  if (page.kind === 'radio') {
    const stations = (await api.radioStations())?.stations ?? [], at = page.station ? stations.findIndex((station) => station.slug === page.station) : null;
    if (at === -1) return null;
    const station = at === null ? null : stations[at];
    const path = station ? `/radio/${encodeURIComponent(station.slug)}` : '/radio';
    // the card is read once and kept by whoever unfurls it, so it names the station, not the song
    return {
      type: 'website',
      title: station ? `${station.name} radio` : `radio on ${SITE_NAME}`,
      description: station ? station.description : 'always on. pick a station and listen along with everyone else.',
      url: origin + path,
      image: drawnPicture(origin, path),
      imageAlt: station ? `${station.name} radio on ${SITE_NAME}` : `${SITE_NAME} radio`,
      picture: async () => ({ scene: { kind: 'dial', at, stations: stations.length || 5 } })
    };
  }

  if (page.kind === 'tag') {
    const count = (await api.tags())?.data?.find((tag) => tag.name === page.name)?.track_count;
    const path = `/tag/${encodeURIComponent(page.name)}`;
    return {
      type: 'website',
      title: `#${page.name} on ${SITE_NAME}`,
      description: count ? plural(count, 'track') : `tracks tagged #${page.name}`,
      url: origin + path,
      image: drawnPicture(origin, path),
      imageAlt: `covers of tracks tagged #${page.name}`,
      picture: async () => {
        const tracks = ((await api.taggedTracks(page.name))?.data ?? []).filter(showable);
        const front = tracks.find((track) => track.media?.artwork?.url) ?? tracks[0];
        if (!front) return { scene: { kind: 'rings' } };
        const rest = tracks.filter((track) => track.media?.artwork?.url);
        return { scene: { kind: 'stack', size: 430, front: artOf(front), behind: inside(rest, coverKey(front)) }, ground: artOf(front).url };
      }
    };
  }

  if (page.kind === 'jam') {
    // host~key, as packages/core/src/site-paths.ts writes it. who is in the room, and what's playing, stays in the room
    const host = /^(did:(?:plc|web):[^/?#~\s]+)~[a-zA-Z0-9_-]{1,64}$/.exec(page.room)?.[1];
    const artist = host ? await api.artist(host) : null;
    if (!artist) return null;
    const started = url.searchParams.get('track');
    const path = `/jam/${pathPart(page.room)}`, query = started ? `?track=${encodeURIComponent(started)}` : '';
    const image = drawnPicture(origin, path);
    return {
      type: 'website',
      title: `join ${artist.display_name?.trim() || artist.handle}'s jam`,
      description: `listen along together on ${SITE_NAME}`,
      url: origin + path + query,
      image: { ...image, url: image.url + query },
      imageAlt: `${artist.display_name?.trim() || artist.handle} and an empty seat`,
      picture: async () => {
        const track = started ? await api.track(started) : null;
        return { scene: { kind: 'seats', face: { url: artist.avatar_url } }, ground: showable(track) ? track.media?.artwork?.url || null : null, accent: artist.look?.accent ?? null };
      }
    };
  }

  if (page.kind === 'icon-pack') {
    const uri = `at://${page.did}/tech.waow.doodl.iconpack/${page.rkey}`, pack = await api.iconPack(uri);
    if (!pack) return null;
    const path = `/icon-packs/${pathPart(page.did)}/${pathPart(page.rkey)}`;
    return {
      type: 'website',
      title: pack.name,
      description: `an icon pack for ${SITE_NAME}`,
      url: origin + path,
      image: drawnPicture(origin, path),
      imageAlt: `drawings from ${pack.name}`,
      picture: async () => ({ scene: { kind: 'icons', pack: uri, cid: pack.cid } })
    };
  }

  return null;
}

const escape = (text) =>
  String(text).replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[ch]);

const meta = (key, name, content) => (content || content === 0 ? `<meta ${key}="${name}" content="${escape(content)}" />` : '');

/** the head tags for a card */
export function headTags(card) {
  const { image } = card;
  const tags = [
    `<title>${escape(card.title.endsWith(SITE_NAME) ? card.title : `${card.title} | ${SITE_NAME}`)}</title>`,
    meta('name', 'description', card.description),
    `<link rel="canonical" href="${escape(card.url)}" />`,
    meta('property', 'og:type', card.type),
    meta('property', 'og:site_name', SITE_NAME),
    meta('property', 'og:title', card.title),
    meta('property', 'og:description', card.description),
    meta('property', 'og:url', card.url),
    meta('property', 'og:image', image.url),
    meta('property', 'og:image:secure_url', image.url),
    meta('property', 'og:image:type', image.type),
    meta('property', 'og:image:width', image.width),
    meta('property', 'og:image:height', image.height),
    meta('property', 'og:image:alt', card.imageAlt),
    card.audio ? meta('property', 'og:audio', card.audio.url) : '',
    card.audio ? meta('property', 'og:audio:type', card.audio.type) : '',
    card.music?.duration ? meta('property', 'music:duration', Math.round(card.music.duration)) : '',
    // no music:musician: Messages opens that page and prints its name under a title that already says it
    meta('name', 'twitter:card', 'summary_large_image'),
    meta('name', 'twitter:title', card.title),
    meta('name', 'twitter:description', card.description),
    meta('name', 'twitter:image', image.url),
    meta('name', 'twitter:image:alt', card.imageAlt),
    card.oembed
      ? `<link rel="alternate" type="application/json+oembed" href="${escape(`${new URL(card.url).origin}/oembed?url=${encodeURIComponent(card.oembed)}&format=json`)}" title="${escape(card.title)}" />`
      : '',
    card.at?.canonical ? meta('name', 'at:canonical', card.at.canonical) : '',
    card.at?.author ? meta('name', 'at:author', card.at.author) : ''
  ];
  return tags.filter(Boolean).join('\n\t\t');
}

const PREVIEW_BLOCK = /<!-- link-preview -->[\s\S]*?<!-- \/link-preview -->/;

/** the static shell with its site-wide card swapped for this page's */
export function injectCard(html, card) {
  const tags = `<!-- link-preview -->\n\t\t${headTags(card)}\n\t\t<!-- /link-preview -->`;
  const withoutTitle = html.replace(/<title>[\s\S]*?<\/title>\s*/, '');
  return PREVIEW_BLOCK.test(withoutTitle) ? withoutTitle.replace(PREVIEW_BLOCK, () => tags) : withoutTitle.replace('</head>', () => `${tags}\n\t</head>`);
}

const OEMBED_SIZES = { track: [400, 165, 165], album: [400, 380, 600], playlist: [400, 380, 600], artist: [400, 380, 600] };

/** oEmbed for a plyr.fm page link: a rich embed of its player */
export async function oembed(requestUrl, api) {
  const target = requestUrl.searchParams.get('url');
  const format = requestUrl.searchParams.get('format') || 'json';
  if (format !== 'json') return { status: 501, body: { error: 'only json format is supported' } };
  if (!target) return { status: 400, body: { error: 'url is required' } };
  let parsed;
  try { parsed = new URL(target); } catch { return { status: 404, body: { error: 'unsupported url' } }; }
  const origin = requestUrl.origin;
  let path = parsed.pathname;
  let page = route(path);
  if (page?.kind === 'legacy-album' || page?.kind === 'legacy-playlist') {
    const moved = await preview(new URL(path, origin), api);
    path = moved?.redirect ? new URL(moved.redirect).pathname : path;
    page = moved?.redirect ? route(path) : null;
  }
  if (!page || !['track', 'album', 'playlist', 'artist'].includes(page.kind)) return { status: 404, body: { error: 'unsupported url' } };

  let card;
  let embedPath;
  if (page.kind === 'track') {
    const track = await api.track(page.id);
    if (!track || !embeddable(track)) return { status: 404, body: { error: 'track not found' } };
    card = await preview(new URL(`/track/${page.id}`, origin), { track: async () => track });
    embedPath = `/embed/track/${track.legacy_id || track.id}`;
  } else {
    card = await preview(new URL(path, origin), api);
    if (!card?.oembed) return { status: 404, body: { error: `${page.kind} not found` } };
    embedPath = `/embed${new URL(card.url).pathname}`;
  }

  const [defaultWidth, defaultHeight, maxHeight] = OEMBED_SIZES[page.kind];
  const askedWidth = Number(requestUrl.searchParams.get('maxwidth')) || defaultWidth;
  const askedHeight = Number(requestUrl.searchParams.get('maxheight')) || defaultHeight;
  // never larger than the caller's maxwidth/maxheight (oEmbed 2.2.1)
  const width = Math.min(askedWidth, 800);
  const height = Math.min(askedHeight, maxHeight);
  const body = {
    version: '1.0',
    type: 'rich',
    provider_name: SITE_NAME,
    provider_url: origin,
    title: card.title,
    author_name: card.author.name,
    author_url: card.author.url,
    width,
    height,
    html: `<iframe src="${escape(origin + embedPath)}" width="${width}" height="${height}" frameborder="0" allow="autoplay; encrypted-media" style="border-radius: 8px;"></iframe>`,
    cache_age: API_CACHE_SECONDS,
    thumbnail_url: card.image.url,
    thumbnail_width: card.image.width,
    thumbnail_height: card.image.height
  };
  return { status: 200, body };
}

// draws a card's picture (edge/draw.js) and reads an icon pack (packages/core), set by the built worker (scripts/build-edge.mjs)
let drawPicture = null, readIconPack = null;
/** goes up when the drawing itself changes, so kept pictures are drawn again */
const PICTURES = 1;
export function useDrawing(draw, readPack) { drawPicture = draw; readIconPack = readPack; }

const DRAWN_SECONDS = 86_400;

/**
 * The picture at /og{path}.jpg. What goes in it is looked up on every request, so a track that was hidden or got a new
 * cover changes with the API's own cache; the drawing is kept under a name made from everything that went into it.
 */
export async function ogImage(page, url, api, { draw = drawPicture, cache = globalThis.caches?.default, ctx } = {}) {
  const headers = (seconds, how) => ({ 'cache-control': `public, max-age=${seconds}`, 'x-plyr-og': how });
  const instead = (seconds) => new Response(null, { status: 302, headers: { location: homePicture(url.origin).url, ...headers(seconds, 'fallback') } });
  const card = await preview(new URL(page.path + url.search, url.origin), api).catch(() => null);
  if (!card?.picture || !draw) return instead(300);
  try {
    const plan = await card.picture();
    const name = [...new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(JSON.stringify([PICTURES, plan]))))].map((byte) => byte.toString(16).padStart(2, '0')).join('');
    const key = `${url.origin}/og/drawn/${name}.jpg`;
    const kept = await cache?.match(key).catch(() => null);
    if (kept) return new Response(kept.body, { headers: { 'content-type': 'image/jpeg', ...headers(3600, 'kept') } });
    const { card: bytes, whole } = await draw(plan, api);
    if (whole && cache) {
      const keep = cache.put(key, new Response(bytes, { headers: { 'content-type': 'image/jpeg', 'cache-control': `public, max-age=${DRAWN_SECONDS}` } })).catch(() => {});
      if (ctx) ctx.waitUntil(keep); else await keep;
    }
    return new Response(bytes, { headers: { 'content-type': 'image/jpeg', ...headers(whole ? 3600 : 300, 'drawn') } });
  } catch (error) {
    console.error('link picture did not draw', page.path, String(error?.stack || error));
    return instead(60);
  }
}

const API_ORIGIN = '__PLYR_API_ORIGIN__';
const SITE_ORIGIN = '__PLYR_SITE_ORIGIN__';
const OLD_SITE_HOST = 'next.plyr.fm';

/**
 * next.plyr.fm once plyr.fm is the site: its native client document stays (iOS
 * builds on the old client id keep signing in until they update) and every page
 * moves to the same path on plyr.fm. While next.plyr.fm is the site, nothing.
 */
export function oldHost(url, siteOrigin) {
  if (url.hostname !== OLD_SITE_HOST || !siteOrigin.startsWith('https://') || new URL(siteOrigin).hostname === OLD_SITE_HOST) return null;
  if (url.pathname === '/oauth-native-client-metadata.json') return { asset: '/next-native-client-metadata.json' };
  return { redirect: siteOrigin + url.pathname + url.search };
}

// what draws the pages that go out with their first screen, set by the built worker (scripts/build-edge.mjs)
let drawn = null;
export function useFirstScreen(render, version) { drawn = { render, version }; }
/** the pages drawn ahead of the app, without anything that would make them someone's own */
const drawnAhead = (request, url, page) => drawn && request.method === 'GET' && page?.kind === 'home' && !url.search;

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    if (TURNED_AWAY.test(request.headers.get('user-agent') || '') && url.pathname !== '/robots.txt') {
      return new Response('automated crawling is not allowed here\n', { status: 403, headers: { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store' } });
    }
    const old = oldHost(url, SITE_ORIGIN);
    if (old?.redirect) return Response.redirect(old.redirect, 301);
    if (old?.asset) return env.ASSETS.fetch(new Request(new URL(old.asset, url.origin), request));
    const apiOrigin = API_ORIGIN.startsWith('http') ? API_ORIGIN : 'https://api.plyr.fm';
    const api = createApi(apiOrigin);

    if (url.pathname === '/oembed') {
      const { status, body } = await oembed(url, api);
      return new Response(JSON.stringify(body), {
        status,
        headers: {
          'content-type': 'application/json; charset=utf-8',
          'access-control-allow-origin': '*',
          'cache-control': status === 200 ? `public, max-age=${API_CACHE_SECONDS}` : 'public, max-age=60'
        }
      });
    }

    if (url.pathname === '/robots.txt' || url.pathname === '/llms.txt') {
      const text = url.pathname === '/robots.txt' ? robots(url.origin) : llmsTxt(url.origin, apiOrigin);
      return new Response(text, { headers: { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'public, max-age=3600' } });
    }
    if (url.pathname === '/.well-known/apple-app-site-association') {
      return new Response(JSON.stringify(APP_LINKS), { headers: { 'content-type': 'application/json', 'cache-control': 'public, max-age=3600' } });
    }
    if (url.pathname === '/sitemap.xml') {
      return new Response(await sitemap(url.origin, api), { headers: { 'content-type': 'application/xml; charset=utf-8', 'cache-control': 'public, max-age=3600' } });
    }
    const moved = url.pathname.startsWith('/at/') ? await atUriPath(url.pathname, api) : movedPath(url.pathname);
    if (moved) return Response.redirect(new URL(moved + url.search, url.origin).href, 301);

    const page = route(url.pathname);
    const short = ['track', 'album', 'playlist'].includes(page?.kind) && canonicalId(page.id);
    if (short && short !== page.id) return Response.redirect(new URL(`/${page.kind}/${short}${url.search}`, url.origin).href, 301);
    if (page?.kind === 'og') return ogImage(page, url, api, { ctx });
    // old production album and playlist links move for everyone, not only unfurlers
    if (page?.kind === 'legacy-album' || page?.kind === 'legacy-playlist') {
      const moved = await preview(url, api).catch(() => null);
      if (moved?.redirect) return Response.redirect(moved.redirect, 301);
      return env.ASSETS.fetch(request);
    }
    if (!wantsPreview(request) && drawnAhead(request, url, page)) {
      const shell = await env.ASSETS.fetch(new Request(new URL('/', url)));
      return shell.ok ? withFirstScreen(shell, url, drawn.version, drawn.render, ctx, async href => {
        const sheet = await env.ASSETS.fetch(new Request(new URL(href, url)));
        if (!sheet.ok || !sheet.headers.get('content-type')?.includes('css')) throw new Error(`no stylesheet at ${href}`);
        // its own addresses are relative to the file it was in
        return (await sheet.text()).replace(/url\((["']?)(?!data:|https?:|\/|#)([^"')]+)\1\)/g, (_, quote, path) => `url(${new URL(path, new URL(href, url)).pathname})`);
      }) : shell;
    }
    if (!page || !wantsPreview(request)) return env.ASSETS.fetch(request);

    const [shell, card] = await Promise.all([
      env.ASSETS.fetch(new Request(new URL('/', url), request)),
      preview(url, api).catch(() => null)
    ]);
    if (!card || card.redirect || !shell.ok) return env.ASSETS.fetch(request);
    const html = injectCard(await shell.text(), card);
    const headers = new Headers(shell.headers);
    headers.delete('content-length');
    headers.delete('etag');
    headers.set('content-type', 'text/html; charset=utf-8');
    headers.set('cache-control', 'public, max-age=0, must-revalidate');
    headers.set('x-plyr-preview', page.kind);
    return new Response(request.method === 'HEAD' ? null : html, { status: 200, headers });
  }
};
