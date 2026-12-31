import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { artistName } from '@plyr/next-core/artist-name';
import * as edge from '../edge/link-preview.js';

// the worker is plain JS for Cloudflare; its inferred types are too narrow to assert against
const { default: worker, oldHost, headTags, injectCard, oembed, ogImage, preview, route, slugify, wantsPreview } = edge as any;

const uri = 'at://did:plc:artist/fm.plyr.track/3abc';
const trackId = 'trk_' + btoa(uri).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const albumUri = 'at://did:plc:artist/fm.plyr.list/3alb';
const albumId = 'alb_' + btoa(albumUri).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');

const track = (overrides: Record<string, unknown> = {}) => ({
  object: 'track',
  id: trackId,
  legacy_id: 1667,
  record: { uri },
  metadata: { title: 'bolloré <est> ton "ennemi"', artist_name: 'Old Name', album: 'edits', duration_seconds: 109 },
  artist: { did: 'did:plc:artist', profile: { handle: 'warklo.test', display_name: 'Warklo', avatar_url: 'https://cdn.bsky.app/img/avatar/plain/did:plc:artist/x' } },
  media: { artwork: { url: 'https://images.plyr.fm/images/9029ce64709a5717.png' }, origins: [{ url: 'https://audio.plyr.fm/audio/d49.flac', media_type: 'flac' }] },
  access: { visibility: 'public' },
  moderation: { self_labels: [], operator_labels: [] },
  ...overrides
});

const album = {
  object: 'album',
  id: albumId,
  record: { uri: albumUri },
  metadata: { name: 'Études pour DAC' },
  owner: { did: 'did:plc:artist', profile: { handle: 'warklo.test', display_name: 'Nick' } },
  media: { artwork: { url: 'https://images.plyr.fm/images/cover.jpg' } },
  metrics: { member_count: 3, available_count: 2 },
  members: [{ track: { metadata: { duration_seconds: 100 } } }, { track: { metadata: { duration_seconds: 80 } } }, { track: null }]
};

const api = (over: Record<string, unknown> = {}) => ({
  track: async (id: string) => (id === '1667' || id === trackId ? track() : null),
  artist: async (actor: string) => (actor === 'warklo.test' ? { did: 'did:plc:artist', handle: 'warklo.test', display_name: 'Nick', avatar_url: 'https://cdn.bsky.app/a.jpg' } : null),
  artistMetrics: async () => ({ totals: { tracks: 12 } }),
  albums: async () => ({ data: [album] }),
  album: async (id: string) => (id === albumId ? album : null),
  playlist: async () => null,
  artistTracks: async () => ({ data: [] }),
  taggedTracks: async () => ({ data: [] }),
  tags: async () => ({ data: [{ name: 'ambient', track_count: 58 }] }),
  radioStations: async () => lineup,
  iconPack: async () => null,
  ...over
});

test('a card names the artist the way the site does', () => {
  for (const display_name of ['Jonesy', '', ' ', 'warklo.test', 'Warklo.test', 'did:plc:artist']) for (const artist_name of ['Old Name', '', null]) {
    const value = track({ metadata: { artist_name }, artist: { did: 'did:plc:artist', profile: { handle: 'warklo.test', display_name } } });
    assert.equal(edge.artistName(value), artistName(value as never));
  }
});

test('routes cover the shareable pages and production album links', () => {
  assert.deepEqual(route('/track/1667'), { kind: 'track', id: '1667' });
  assert.deepEqual(route('/track/1667/'), { kind: 'track', id: '1667' });
  assert.deepEqual(route('/u/warklo.test'), { kind: 'artist', actor: 'warklo.test' });
  assert.deepEqual(route('/u/warklo.test/album/etudes-pour-dac'), { kind: 'legacy-album', actor: 'warklo.test', slug: 'etudes-pour-dac' });
  assert.deepEqual(route('/tag/lo%20fi'), { kind: 'tag', name: 'lo fi' });
  assert.deepEqual(route('/'), { kind: 'home' });
  assert.deepEqual(route('/atlas'), { kind: 'atlas' });
  assert.deepEqual(route('/app'), { kind: 'app' });
  assert.deepEqual(route('/radio'), { kind: 'radio', station: null });
  assert.deepEqual(route('/radio/deep-cuts'), { kind: 'radio', station: 'deep-cuts' });
  assert.equal(route('/radio/loved/listen'), null);
  assert.equal(route('/track/1/edit'), null);
  assert.equal(route('/settings'), null);
});

test('slugify matches production', () => {
  assert.equal(slugify('Études pour DAC'), 'etudes-pour-dac');
  assert.equal(slugify('Album (Deluxe Edition)'), 'album-deluxe-edition');
  assert.equal(slugify('tūnņg'), 'tunng');
  assert.equal(slugify('  Test   Multiple   Spaces '), 'test-multiple-spaces');
});

test('browsers skip the preview; unfurlers get it', () => {
  const req = (headers: Record<string, string>) => new Request('https://next.plyr.fm/track/1', { headers });
  assert.equal(wantsPreview(req({ 'sec-fetch-mode': 'navigate', 'user-agent': 'Mozilla/5.0 Safari' })), false);
  assert.equal(wantsPreview(req({ 'user-agent': 'Mozilla/5.0 (compatible; Bluesky Cardyb/1.1; +mailto:support@bsky.app)' })), true);
  assert.equal(wantsPreview(req({ 'user-agent': 'facebookexternalhit/1.1 Facebot Twitterbot/1.0' })), true);
  assert.equal(wantsPreview(req({ 'sec-fetch-mode': 'navigate', 'user-agent': 'Mozilla/5.0 (compatible; Discordbot/2.0)' })), true);
});

test('a track card names the track, artist, length and album, at its canonical link', async () => {
  const card = await preview(new URL(`https://plyr.fm/track/${trackId}`), api());
  assert.equal(card.title, 'bolloré <est> ton "ennemi" by Warklo');
  assert.equal(card.description, 'track · 1:49 · on edits');
  assert.equal(card.url, 'https://plyr.fm/track/1667');
  assert.equal(card.audio.url, 'https://audio.plyr.fm/audio/d49.flac');
  assert.equal(card.audio.type, 'audio/flac');
  assert.equal(card.oembed, 'https://plyr.fm/track/1667');
});

test('an open track plays inside the preview wherever its file is kept, unless downloads are off', async () => {
  const old = 'https://audio.plyr.fm/audio/d49.mp3', upload = 'https://media.plyr.fm/media/57a9/dc8c', copy = 'https://media.plyr.fm/audio/bafk';
  const viaApi = 'https://api.plyr.fm/audio/432e', elsewhere = 'https://artist.example/song.mp3';
  const audio = async (urls: string[], download_policy = 'open') => {
    const access = { visibility: 'public', gate: null, space_uri: null, download_policy };
    const media = { origins: urls.map((url) => ({ url, media_type: 'mp3' })) };
    const card = await preview(new URL('https://plyr.fm/track/1667'), api({ track: async () => track({ access, media }) }));
    assert.equal(headTags(card, 'https://plyr.fm/previews/home.jpg').includes('og:audio'), Boolean(card.audio));
    return card.audio?.url ?? null;
  };
  for (const url of [old, upload, copy, viaApi, elsewhere]) assert.equal(await audio([url]), url);
  assert.equal(await audio([elsewhere, copy]), copy, 'our copy first');
  assert.equal(await audio(['http://artist.example/song.mp3']), null);
  assert.equal(await audio([]), null);
  assert.equal(await audio([old], 'ask'), old);
  for (const policy of ['off', 'supporters']) assert.equal(await audio([viaApi], policy), null, policy);
});

test('labeled and gated tracks carry no audio or embed, and a labeled one hides its cover', async () => {
  const adult = await preview(new URL('https://plyr.fm/track/1667'), api({ track: async () => track({ moderation: { self_labels: ['sexual'], operator_labels: [] } }) }));
  const drawn = await adult.picture();
  assert.equal(drawn.scene.kind, 'wave');
  assert.doesNotMatch(JSON.stringify(drawn), /9029ce64709a5717/);
  assert.equal(adult.audio, null);
  assert.equal(adult.oembed, null);
  const gated = await preview(new URL('https://plyr.fm/track/1667'), api({ track: async () => track({ access: { visibility: 'supporters', gate: { type: 'x' } } }) }));
  assert.equal((await gated.picture()).scene.front.url, 'https://images.plyr.fm/images/9029ce64709a5717.png');
  assert.equal(gated.audio, null);
  assert.equal(gated.oembed, null);
  const hidden = await preview(new URL('https://plyr.fm/track/1667'), api({ track: async () => track({ access: { visibility: 'private' } }) }));
  assert.equal(hidden, null);
});

test('album, artist and legacy album links', async () => {
  const card = await preview(new URL(`https://plyr.fm/album/${albumId}`), api());
  assert.equal(card.title, 'Études pour DAC by Nick');
  assert.equal(card.description, 'album · 2 tracks · 3 min');
  const artist = await preview(new URL('https://plyr.fm/u/warklo.test'), api());
  assert.equal(artist.title, 'Nick');
  assert.equal(artist.description, '12 tracks on plyr.fm');
  const listener = await preview(new URL('https://plyr.fm/u/warklo.test'), api({ artistMetrics: async () => null }));
  assert.equal(listener.description, 'listening on plyr.fm');
  const moved = await preview(new URL('https://plyr.fm/u/warklo.test/album/etudes-pour-dac?x=1'), api());
  assert.deepEqual(moved, { redirect: `https://plyr.fm/album/${albumId}?x=1` });
  // production albums that were only a name on the tracks land on the artist's page
  assert.deepEqual(await preview(new URL('https://plyr.fm/u/warklo.test/album/nope'), api()), { redirect: 'https://plyr.fm/u/warklo.test' });
  assert.deepEqual(await preview(new URL('https://plyr.fm/embed/album/warklo.test/nope'), api()), { redirect: 'https://plyr.fm/embed/u/warklo.test' });
});

test('the get the app card says where plyr.fm runs', async () => {
  const card = await preview(new URL('https://plyr.fm/app'), api());
  assert.equal(card?.title, 'get plyr.fm');
  assert.equal(card?.url, 'https://plyr.fm/app');
  assert.match(card?.description ?? '', /iPhone, Mac, Linux and the web/);
});

test('the atlas card is a large picture of the map', async () => {
  const card = await preview(new URL('https://plyr.fm/atlas'), api());
  assert.equal(card?.url, 'https://plyr.fm/atlas');
  assert.deepEqual(card?.image, { url: 'https://plyr.fm/previews/atlas.jpg', type: 'image/jpeg', width: 1200, height: 630 });
  assert.match(headTags(card!), /twitter:card" content="summary_large_image"/);
});

const lineup = { default_slug: 'loved', stations: [
  { slug: 'loved', name: 'loved', description: 'the most-played tracks on plyr.fm' },
  { slug: 'firehose', name: 'firehose', description: 'the atproto firehose, sonified' }
] };

test('a station link names the station, never what it is playing', async () => {
  const loved = await preview(new URL('https://plyr.fm/radio/loved'), api());
  assert.equal(loved.title, 'loved radio');
  assert.equal(loved.description, 'the most-played tracks on plyr.fm');
  assert.equal(loved.image.url, 'https://plyr.fm/og/radio/loved.jpg');
  assert.deepEqual((await loved.picture()).scene, { kind: 'dial', at: 0, stations: 2 });
  assert.equal(await preview(new URL('https://plyr.fm/radio/jazz'), api()), null);
  const radio = await preview(new URL('https://plyr.fm/radio'), api());
  assert.equal(radio.url, 'https://plyr.fm/radio');
  assert.equal((await radio.picture()).scene.at, null);
});

test('a list without its own cover uses its first member with art', async () => {
  const bare = { ...album, media: { artwork: null }, members: [{ track: null }, { track: track({ media: { artwork: { url: 'https://images.plyr.fm/images/m.png' } } }) }] };
  const card = await preview(new URL(`https://plyr.fm/album/${albumId}`), api({ album: async () => bare }));
  assert.equal((await card.picture()).scene.front.url, 'https://images.plyr.fm/images/m.png');
});

test('the shell gets one title and one set of tags, escaped', async () => {
  const shell = await readFile(new URL('../src/app.html', import.meta.url), 'utf8');
  const card = await preview(new URL('https://plyr.fm/track/1667'), api());
  const html = injectCard(shell, card);
  assert.equal(html.match(/<title>/g)?.length, 1);
  assert.equal(html.match(/property="og:title"/g)?.length, 1);
  assert.equal(html.match(/name="twitter:card"/g)?.length, 1);
  assert.match(html, /<title>bolloré &lt;est&gt; ton &quot;ennemi&quot; by Warklo \| plyr\.fm<\/title>/);
  assert.match(html, /property="og:image" content="https:\/\/plyr\.fm\/og\/track\/1667\.jpg"/);
  assert.match(html, /property="og:image:width" content="1200"/);
  assert.match(html, /property="og:image:height" content="630"/);
  assert.doesNotMatch(html, /music:musician/, 'Messages would print the artist a second time');
  assert.match(html, /name="twitter:card" content="summary_large_image"/);
  assert.match(html, /rel="alternate" type="application\/json\+oembed" href="https:\/\/plyr\.fm\/oembed\?url=https%3A%2F%2Fplyr\.fm%2Ftrack%2F1667&amp;format=json"/);
  assert.match(html, /name="at:canonical" content="at:\/\/did:plc:artist\/fm\.plyr\.track\/3abc"/);
  assert.ok(html.includes('id="boot"'), 'the app shell is untouched');
});

test('an unlisted track embeds; one closed to some people never does', async () => {
  const space = 'at://did:plc:artist/space/fm.plyr.audio/closed';
  for (const [access, open] of [
    [{ visibility: 'unlisted', gate: null, space_uri: null }, true],
    [{ visibility: 'unlisted', gate: null, space_uri: space }, false],
    [{ visibility: 'unlisted', gate: { type: 'any' }, space_uri: null }, false],
    [{ visibility: 'public', gate: null, space_uri: space }, false],
    [{ visibility: 'private', gate: null, space_uri: space }, false],
    [{ visibility: 'supporters', gate: null, space_uri: null }, false]
  ] as const) {
    const served = api({ track: async () => track({ access }) });
    const answer = await oembed(new URL('https://plyr.fm/oembed?url=' + encodeURIComponent('https://plyr.fm/track/1667')), served);
    assert.equal(answer.status, open ? 200 : 404, JSON.stringify(access));
    const card = await preview(new URL('https://plyr.fm/track/1667'), served);
    assert.equal(Boolean(card?.oembed), open, JSON.stringify(access));
    assert.equal(Boolean(card?.audio), open, JSON.stringify(access));
  }
});

test('oembed answers tracks, albums and production album links, never gated tracks', async () => {
  const one = await oembed(new URL('https://plyr.fm/oembed?url=' + encodeURIComponent('https://plyr.fm/track/1667')), api());
  assert.equal(one.status, 200);
  assert.equal(one.body.type, 'rich');
  assert.equal(one.body.author_name, 'Warklo');
  assert.equal(one.body.author_url, 'https://plyr.fm/u/warklo.test');
  assert.equal(one.body.height, 165);
  assert.match(one.body.html, /src="https:\/\/plyr\.fm\/embed\/track\/1667"/);
  const legacy = await oembed(new URL('https://plyr.fm/oembed?maxheight=9999&url=' + encodeURIComponent('https://plyr.fm/u/warklo.test/album/etudes-pour-dac')), api());
  assert.equal(legacy.status, 200);
  assert.equal(legacy.body.height, 600);
  assert.match(legacy.body.html, new RegExp(`/embed/album/${albumId}"`));
  const gated = await oembed(new URL('https://plyr.fm/oembed?url=' + encodeURIComponent('https://plyr.fm/track/1667')), api({ track: async () => track({ access: { visibility: 'supporters', gate: { type: 'x' } } }) }));
  assert.equal(gated.status, 404);
  assert.equal((await oembed(new URL('https://plyr.fm/oembed?url=https://plyr.fm/settings'), api())).status, 404);
  assert.equal((await oembed(new URL('https://plyr.fm/oembed?format=xml&url=x'), api())).status, 501);
});

test('the worker serves browsers the static file and unfurlers the card', async () => {
  const shell = await readFile(new URL('../src/app.html', import.meta.url), 'utf8');
  const seen: string[] = [];
  const env = { ASSETS: { fetch: async (request: Request) => { seen.push(new URL(request.url).pathname); return new Response(shell, { headers: { 'content-type': 'text/html' } }); } } };
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (input: RequestInfo | URL) => {
    const url = new URL(String(input));
    if (url.pathname.endsWith('.getTrack') && url.searchParams.get('legacyId') === '1667') return Response.json(track());
    return new Response('{}', { status: 404 });
  };
  try {
    const browser = await worker.fetch(new Request('https://plyr.fm/track/1667', { headers: { 'sec-fetch-mode': 'navigate', 'user-agent': 'Mozilla/5.0' } }), env);
    assert.equal(browser.headers.get('x-plyr-preview'), null);
    const bot = await worker.fetch(new Request('https://plyr.fm/track/1667', { headers: { 'user-agent': 'Bluesky Cardyb/1.1' } }), env);
    assert.equal(bot.headers.get('x-plyr-preview'), 'track');
    assert.match(await bot.text(), /og:title" content="bolloré/);
    const missing = await worker.fetch(new Request('https://plyr.fm/track/999', { headers: { 'user-agent': 'Bluesky Cardyb/1.1' } }), env);
    assert.equal(missing.headers.get('x-plyr-preview'), null);
    assert.equal(missing.status, 200);
  } finally {
    globalThis.fetch = realFetch;
  }
  assert.deepEqual(seen, ['/track/1667', '/', '/', '/track/999']);
});

const playlistUri = 'at://did:plc:owner/fm.plyr.list/3pls';
const legacy = { '18111b6d-d16d-47a9-ab98-d96f505e2372': playlistUri };

test('production playlist and embed links move to their next records', async () => {
  const uuid = '18111b6d-d16d-47a9-ab98-d96f505e2372';
  const pls = 'pls_' + btoa(playlistUri).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  assert.deepEqual(route(`/playlist/${uuid}`), { kind: 'legacy-playlist', id: uuid });
  assert.deepEqual(await preview(new URL(`https://plyr.fm/playlist/${uuid}?ref=x`), api(), legacy), { redirect: `https://plyr.fm/playlist/${pls}?ref=x` });
  assert.deepEqual(await preview(new URL(`https://plyr.fm/embed/playlist/${uuid}`), api(), legacy), { redirect: `https://plyr.fm/embed/playlist/${pls}` });
  assert.equal(await preview(new URL('https://plyr.fm/playlist/00000000-0000-4000-8000-000000000000'), api(), legacy), null);
  assert.equal(await preview(new URL('https://plyr.fm/playlist/constructor'), api(), { }), null);
  assert.deepEqual(await preview(new URL('https://plyr.fm/embed/album/warklo.test/etudes-pour-dac'), api()), { redirect: `https://plyr.fm/embed/album/${albumId}` });
  assert.equal(route('/embed/track/1667'), null, 'other embeds stay static');
});

const cover = (name: string) => ({ artwork: { url: `https://images.plyr.fm/images/${name}.png` } });
const other = (name: string, over: Record<string, unknown> = {}) => track({ record: { uri: `at://did:plc:artist/fm.plyr.track/${name}` }, media: cover(name), access: { visibility: 'public' }, ...over });
const closed = [
  other('unlisted', { access: { visibility: 'unlisted' } }),
  other('onlyyou', { access: { visibility: 'private' } }),
  other('sold', { access: { visibility: 'supporters' } }),
  other('flagged', { moderation: { self_labels: [], operator_labels: ['copyright-violation'] } }),
  other('adult', { moderation: { self_labels: [], operator_labels: ['porn'] } })
];

test('covers peeking out behind are only ones anyone can find', async () => {
  const tracks = [...closed, other('one'), other('one'), other('two'), other('three'), other('four'), other('five')];
  const served = api({ playlist: async () => ({ ...album, object: 'playlist', media: { artwork: null }, members: tracks.map((one) => ({ track: one })) }), artistTracks: async () => ({ data: [...tracks, other('theirs', { artist: { did: 'did:plc:else', profile: {} } })] }), taggedTracks: async () => ({ data: tracks }) });
  for (const path of ['/playlist/pls_x', '/u/warklo.test', '/tag/ambient']) {
    const plan = await (await preview(new URL(`https://plyr.fm${path}`), served)).picture();
    assert.doesNotMatch(JSON.stringify(plan), /unlisted|onlyyou|sold|flagged|adult|theirs/, path);
    assert.equal(plan.scene.behind.length, 4, path);
    assert.equal(new Set(plan.scene.behind.map((one: any) => one.url)).size, 4, path);
  }
  // an album is its one cover
  const whole = await (await preview(new URL(`https://plyr.fm/album/${albumId}`), api({ album: async () => ({ ...album, members: tracks.map((one) => ({ track: one })) }) }))).picture();
  assert.equal(whole.scene.behind.length, 0);
  // a playlist of closed tracks says nothing about them
  const hidden = await (await preview(new URL('https://plyr.fm/playlist/pls_x'), api({ playlist: async () => ({ ...album, media: { artwork: null }, members: closed.filter((one) => one.access.visibility !== 'supporters' && !one.record.uri.endsWith('flagged')).map((one) => ({ track: one })) }) }))).picture();
  assert.equal(hidden.scene.kind, 'rings');
});

test('a jam link shows its host and an open seat, and nothing about the room', async () => {
  const room = 'did:plc:artist~3f2a';
  const host = { artist: async (actor: string) => (actor === 'did:plc:artist' ? { did: actor, handle: 'warklo.test', display_name: 'Nick', avatar_url: 'https://cdn.bsky.app/a.jpg' } : null) };
  const from = async (served: unknown) => preview(new URL(`https://plyr.fm/jam/${encodeURIComponent(room)}?track=1667`), served);
  const card = await from(api(host));
  assert.equal(card.title, "join Nick's jam");
  // links sent before had %3A in them
  assert.equal(card.url, 'https://plyr.fm/jam/did:plc:artist~3f2a?track=1667');
  assert.deepEqual(JSON.parse(JSON.stringify(card)), JSON.parse(JSON.stringify(await preview(new URL(`https://plyr.fm/jam/${room}?track=1667`), api(host)))));
  assert.equal(card.description, 'listen along together on plyr.fm');
  assert.equal(card.image.url, 'https://plyr.fm/og/jam/did:plc:artist~3f2a.jpg?track=1667');
  const open = await card.picture();
  assert.equal(open.ground, 'https://images.plyr.fm/images/9029ce64709a5717.png');
  for (const one of closed) assert.equal((await (await from(api({ ...host, track: async () => one }))).picture()).ground, null);
  assert.equal(await preview(new URL('https://plyr.fm/jam/nonsense'), api(host)), null);
});

test("a link's picture is in the page owner's color", async () => {
  const look = { accent: '#ea3b2e', icon_pack: 'at://did:plc:maker/tech.waow.doodl.iconpack/3pack', icon_colors: 'drawn' };
  const served = api({ artist: async (actor: string) => ({ did: 'did:plc:artist', handle: actor, look }) });
  for (const path of ['/track/1667', `/album/${albumId}`, '/u/warklo.test', '/jam/did:plc:artist~3f2a'])
    assert.equal((await (await preview(new URL(`https://plyr.fm${path}`), served)).picture()).accent, '#ea3b2e', path);
  // the api says nothing about a look for someone who never picked one, and older answers don't have it
  assert.equal((await (await preview(new URL('https://plyr.fm/track/1667'), api())).picture()).accent, null);
});

test('a picture lives at its page\'s path', () => {
  assert.deepEqual(route('/og/track/1667.jpg'), { kind: 'og', path: '/track/1667' });
  assert.deepEqual(route('/og/radio.jpg'), { kind: 'og', path: '/radio' });
  assert.deepEqual(route('/og/tag/lo%20fi.jpg'), { kind: 'og', path: '/tag/lo%20fi' });
  assert.deepEqual(route('/icon-packs/did:plc:maker/3pack'), { kind: 'icon-pack', did: 'did:plc:maker', rkey: '3pack' });
  for (const path of ['/og/settings.jpg', '/og/track/1667', '/og/u/a/album/b.jpg', '/og/og/track/1.jpg', '/icon-packs/edit', '/icon-packs/not-a-did/3pack']) assert.equal(route(path), null, path);
});

test('a picture is drawn once for what is in it, and a failure is the plain plyr.fm card', async () => {
  const url = new URL('https://plyr.fm/og/track/1667.jpg'), page = route(url.pathname);
  const kept = new Map<string, Response>();
  const cache = { match: async (key: string) => kept.get(key)?.clone(), put: async (key: string, response: Response) => { kept.set(key, response); } };
  let drawings = 0;
  const draw = async () => { drawings++; return { card: new Uint8Array([1]), whole: true }; };
  assert.equal((await ogImage(page, url, api(), { draw, cache })).headers.get('x-plyr-og'), 'drawn');
  assert.equal((await ogImage(page, url, api(), { draw, cache })).headers.get('x-plyr-og'), 'kept');
  assert.equal(drawings, 1);
  // a new cover is a new picture
  await ogImage(page, url, api({ track: async () => track({ media: cover('new') }) }), { draw, cache });
  assert.equal(drawings, 2);
  // one that's missing something isn't kept
  const partial = async () => ({ card: new Uint8Array([1]), whole: false });
  await ogImage(page, url, api({ track: async () => track({ media: cover('gone') }) }), { draw: partial, cache });
  assert.equal(kept.size, 2);
  const { error } = console;
  console.error = () => {};
  try {
    const failed = await ogImage(page, url, api(), { draw: async () => { throw new Error('no'); } });
    assert.equal(failed.status, 302);
    assert.equal(failed.headers.get('location'), 'https://plyr.fm/previews/home.jpg');
  } finally { console.error = error; }
  const hidden = await ogImage(page, url, api({ track: async () => track({ access: { visibility: 'private' } }) }), { draw, cache });
  assert.equal(hidden.headers.get('location'), 'https://plyr.fm/previews/home.jpg');
});

test('old production pages move to the page that does their job now', () => {
	assert.equal(edge.movedPath('/u/zzstoatzz.io/liked'), '/u/zzstoatzz.io');
	assert.equal(edge.movedPath('/liked/zzstoatzz.io/'), '/u/zzstoatzz.io');
	assert.equal(edge.movedPath('/for-you'), '/');
	assert.equal(edge.movedPath('/activity'), '/');
	assert.equal(edge.movedPath('/record'), '/upload');
	assert.equal(edge.movedPath('/costs'), '/stats');
	assert.equal(edge.movedPath('/profile/setup'), '/edit-profile');
	assert.equal(edge.movedPath('/portal/manage'), '/portal');
	assert.equal(edge.movedPath('/portal'), null);
	assert.equal(edge.movedPath('/u/zzstoatzz.io'), null);
	assert.equal(edge.movedPath('/track/12'), null);
});

test('an at-uri link opens the record it names', async () => {
	const did = 'did:plc:abc';
	const api = { album: async (id: string) => (id.startsWith('alb_') && edge.uriFromId(id).endsWith('/album1') ? {} : null) };
	assert.equal(await edge.atUriPath(`/at/${did}/fm.plyr.track/t1`, api), `/track/${edge.idFromUri('trk_', `at://${did}/fm.plyr.track/t1`)}`);
	assert.equal(await edge.atUriPath(`/at/://${did}/fm.plyr.track/t1`, api), `/track/${edge.idFromUri('trk_', `at://${did}/fm.plyr.track/t1`)}`);
	assert.equal(await edge.atUriPath(`/at/${did}/fm.plyr.list/album1`, api), `/album/${edge.idFromUri('alb_', `at://${did}/fm.plyr.list/album1`)}`);
	assert.equal(await edge.atUriPath(`/at/${did}/fm.plyr.list/mix`, api), `/playlist/${edge.idFromUri('pls_', `at://${did}/fm.plyr.list/mix`)}`);
	assert.equal(await edge.atUriPath(`/at/${did}`, api), `/u/${did}`);
	assert.equal(await edge.atUriPath('/at/nonsense', api), '/');
});

test('only plyr.fm itself is open to search engines', () => {
	assert.equal(edge.robots('https://next.plyr.fm'), 'User-agent: *\nDisallow: /\n');
	const live = edge.robots('https://plyr.fm');
	assert.match(live, /User-agent: GPTBot\nDisallow: \//);
	assert.match(live, /Disallow: \/settings/);
	assert.ok(live.includes('Disallow: /*tag=*&tag='));
	assert.match(live, /Sitemap: https:\/\/plyr\.fm\/sitemap\.xml/);
});

test('llms.txt names this host and its appview', async () => {
	const template = await readFile(new URL('../edge/llms.txt', import.meta.url), 'utf8');
	const text = edge.llmsTxt('https://plyr.fm', 'https://api.plyr.fm', template);
	assert.match(text, /^# plyr\.fm\n/);
	assert.match(text, /https:\/\/api\.plyr\.fm\/xrpc\/fm\.plyr\.unspecced\.search\?q=/);
	assert.match(text, /https:\/\/plyr\.fm\/oembed\?url=/);
	assert.doesNotMatch(text, /\bmusic\b|(?<![.\w])plyr(?!\.fm)/i);
});

test('the sitemap lists public tracks and their artists across pages', async () => {
	const track = (id: string, handle: string, visibility = 'public') => ({ id, access: { visibility }, metadata: { created_at: '2026-11-20T10:00:00Z' }, artist: { did: 'did:plc:x', profile: { handle } } });
	const pages: Record<string, unknown> = {
		'': { data: [track('trk_a', 'a.test'), track('trk_hidden', 'b.test', 'unlisted')], has_more: true, next_cursor: 'c1' },
		c1: { data: [track('trk_b', 'a.test')], has_more: false }
	};
	const xml = await edge.sitemap('https://plyr.fm', { tracks: async (cursor?: string) => pages[cursor ?? ''] });
	assert.match(xml, /<loc>https:\/\/plyr\.fm\/track\/trk_a<\/loc><lastmod>2026-11-20<\/lastmod>/);
	assert.match(xml, /<loc>https:\/\/plyr\.fm\/track\/trk_b<\/loc>/);
	assert.doesNotMatch(xml, /trk_hidden/);
	assert.equal(xml.match(/\/u\/a\.test/g)?.length, 1);
	assert.match(xml, /<loc>https:\/\/plyr\.fm\/terms<\/loc>/);
});

test('an older long track, album or playlist link moves to its short id for everyone', async () => {
  const env = { ASSETS: { fetch: async () => { throw new Error('a long link must not reach the static file'); } } };
  const long = (prefix: string, value: string) => prefix + btoa(value).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  const track = 'at://did:plc:a3vq3hjlkz2nbf67bpv5z6qs/fm.plyr.track/3n2zqt7q3v522';
  const list = 'at://did:plc:a3vq3hjlkz2nbf67bpv5z6qs/fm.plyr.list/3n2zqt7q3v522';
  for (const [path, to] of [
    [`/track/${long('trk_', track)}?t=30`, '/track/trk_a3vq3hjlkz2nbf67bpv5z6qs.3n2zqt7q3v522?t=30'],
    [`/album/${long('alb_', list)}`, '/album/alb_a3vq3hjlkz2nbf67bpv5z6qs.3n2zqt7q3v522'],
    [`/playlist/${long('pls_', list)}`, '/playlist/pls_a3vq3hjlkz2nbf67bpv5z6qs.3n2zqt7q3v522']
  ]) {
    const moved = await worker.fetch(new Request('https://plyr.fm' + path, { headers: { 'sec-fetch-mode': 'navigate', 'user-agent': 'Mozilla/5.0' } }), env);
    assert.equal(moved.status, 301, path);
    assert.equal(moved.headers.get('location'), 'https://plyr.fm' + to);
  }
  assert.equal(edge.uriFromId('trk_a3vq3hjlkz2nbf67bpv5z6qs.3n2zqt7q3v522'), track);
});

test('next.plyr.fm keeps its native client document and moves every page once plyr.fm is the site', () => {
  const at = (path: string) => new URL('https://next.plyr.fm' + path);
  // before the flip: nothing changes
  assert.equal(oldHost(at('/track/x'), 'https://next.plyr.fm'), null);
  // an unbuilt worker (placeholder origin) never redirects
  assert.equal(oldHost(at('/track/x'), '__PLYR_SITE_ORIGIN__'), null);
  // other hosts are left alone
  assert.equal(oldHost(new URL('https://plyr.fm/track/x'), 'https://plyr.fm'), null);
  assert.deepEqual(oldHost(at('/oauth-native-client-metadata.json'), 'https://plyr.fm'), { asset: '/next-native-client-metadata.json' });
  assert.deepEqual(oldHost(at('/track/trk_a.b?t=3'), 'https://plyr.fm'), { redirect: 'https://plyr.fm/track/trk_a.b?t=3' });
  assert.deepEqual(oldHost(at('/'), 'https://plyr.fm'), { redirect: 'https://plyr.fm/' });
});

test('an old album link still matches a name next shortened to 64 characters', () => {
  const full = 'a very long album name that keeps going and going past the limit of sixty four';
  const kept = [...new Intl.Segmenter().segment(full)].slice(0, 64).map((s) => s.segment).join('');
  assert.ok(edge.albumSlugMatches(kept, edge.slugify(full)));
  assert.ok(edge.albumSlugMatches('Cloudy Week', 'cloudy-week'));
  assert.ok(!edge.albumSlugMatches('Cloudy', 'cloudy-week'));
  assert.ok(!edge.albumSlugMatches(undefined, 'cloudy-week'));
});

test('the tag scraper is turned away, everyone else gets the page', async () => {
  const env = { ASSETS: { fetch: async () => new Response('shell') } };
  const status = async (path: string, ua?: string) => (await worker.fetch(new Request(`https://plyr.fm${path}`, { headers: ua ? { 'user-agent': ua, 'sec-fetch-mode': 'navigate' } : {} }), env)).status;
  for (const path of ['/', '/?tag=jazz&tag=idm', '/atlas', '/sitemap.xml']) assert.equal(await status(path, 'Lightpanda/1.0'), 403);
  assert.equal(await status('/robots.txt', 'Lightpanda/1.0'), 200);
  for (const ua of ['Mozilla/5.0 Chrome/140.0', 'Mozilla/5.0 (compatible; Googlebot/2.1)', 'Twitterbot/1.0', 'Slackbot-LinkExpanding 1.0', 'Bluesky Cardyb/1.1', undefined]) assert.equal(await status('/', ua), 200);
});
