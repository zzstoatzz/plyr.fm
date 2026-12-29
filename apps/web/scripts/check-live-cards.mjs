// Live: every kind of link says what it is, and its picture is really drawn (edge/link-preview.js, edge/draw.js).
import assert from 'node:assert/strict';
import { idFromUri } from '../edge/link-preview.js';

const site = 'https://plyr.fm', xrpc = 'https://api.plyr.fm/xrpc/fm.plyr.unspecced.';
const wait = { signal: AbortSignal.timeout(60_000) };
const read = async (method, params) => (await fetch(`${xrpc}${method}?${new URLSearchParams(params)}`, wait)).json();

const { data: [track] } = await read('listTracks', { limit: '1' });
const { data: [playlist] } = await read('listPlaylists', { limit: '1' });
const pack = 'did:plc:vs3hnzq2daqbszxlysywzy54/3n5dtg6kr5622';
const links = {
  [`/track/${idFromUri('trk_', track.record.uri)}`]: track.metadata.title,
  [`/playlist/${idFromUri('pls_', playlist.record.uri)}`]: playlist.metadata.name,
  [`/u/${track.artist.profile.handle}`]: null,
  '/tag/ambient': '#ambient', '/radio': 'radio', '/radio/deep-cuts': 'deep cuts radio',
  [`/jam/${track.artist.did}~live-check`]: 'jam', [`/icon-packs/${pack}`]: null
};
const unescape = text => text.replace(/&#39;/g, "'").replace(/&quot;/g, '"').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');
const failed = [];
for (const [path, name] of Object.entries(links)) {
  try {
    const page = await (await fetch(site + path, { ...wait, headers: { 'user-agent': 'Twitterbot/1.0' } })).text();
    const tag = property => unescape(new RegExp(`<meta property="${property}" content="([^"]*)"`).exec(page)?.[1] ?? '');
    if (name) assert.ok(tag('og:title').includes(name), `titled "${tag('og:title')}"`);
    const picture = await fetch(tag('og:image'), { ...wait, redirect: 'manual' }), bytes = await picture.arrayBuffer();
    assert.equal(picture.status, 200, `its picture answered ${picture.status}`);
    assert.equal(picture.headers.get('content-type'), 'image/jpeg');
    assert.ok(bytes.byteLength > 10_000, `its picture is ${bytes.byteLength} bytes`);
    console.log(`${path}: "${tag('og:title')}", "${tag('og:description')}", picture ${picture.headers.get('x-plyr-og')} at ${Math.round(bytes.byteLength / 1000)} KB`);
  } catch (error) { failed.push(path); console.error(`${path}: ${error.message}`); }
}

// a track plays inside the preview (Messages reads og:audio): the newest upload, and one from before the switch.
// one that's sold, or has downloads off, never names its file
const { data: recent } = await read('listTracks', { limit: '100' });
const labeled = t => [t.moderation?.self_labels, t.moderation?.operator_labels].some(labels => labels?.length);
const open = t => t.access.visibility === 'public' && !t.access.gate && !t.access.space_uri && t.access.download_policy === 'open' && !labeled(t);
const newest = recent.find(t => open(t) && t.media.origins.length && !/^live .* check /.test(t.metadata.title)), closed = recent.find(t => t.access.space_uri || t.access.gate);
assert.ok(newest, 'no open track among the newest 100');
const audioOf = async path => /<meta property="og:audio" content="([^"]*)"/.exec(await (await fetch(site + path, { ...wait, headers: { 'user-agent': 'Twitterbot/1.0' } })).text())?.[1];
for (const path of [`/track/${idFromUri('trk_', newest.record.uri)}`, '/track/1696']) {
  try {
    const url = await audioOf(path);
    assert.ok(url, 'no audio in its card');
    const file = await fetch(unescape(url), { ...wait, headers: { range: 'bytes=0-1' } });
    assert.equal(file.status, 206, `its audio answered ${file.status}`);
    assert.match(file.headers.get('content-type') ?? '', /^audio\//);
    console.log(`${path}: plays ${url}`);
  } catch (error) { failed.push(`${path} audio`); console.error(`${path}: ${error.message}`); }
}
if (closed && (await audioOf(`/track/${idFromUri('trk_', closed.record.uri)}`))) { failed.push('closed track audio'); console.error(`${closed.record.uri}: a closed track names its audio`); }
assert.deepEqual(failed, []);
