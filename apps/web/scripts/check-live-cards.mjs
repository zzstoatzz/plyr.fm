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
assert.deepEqual(failed, []);
