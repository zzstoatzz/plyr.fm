// throwaway: proxies api.plyr.fm, but answers the signed-in account's own track list with nate's public
// catalog plus a 45-track coverless bulk upload on dec 19 (the soundcloud import shape).
const http = require('node:http');
const PORT = 5390, API = 'https://api.plyr.fm', NATE = 'did:plc:xbtmt2zjwlrfegqvch7fboei';
const ME = process.env.WALL_FIXTURE_DID;
let catalog;
async function load() {
  if (catalog) return catalog;
  const own = []; let cursor;
  do {
    const r = await (await fetch(`${API}/xrpc/fm.plyr.unspecced.listTracks?artistDid=${NATE}&limit=100${cursor ? `&cursor=${cursor}` : ''}`)).json();
    own.push(...(r.data || [])); cursor = r.has_more ? r.next_cursor : undefined;
  } while (cursor);
  const sample = own[0];
  const bulk = Array.from({ length: 45 }, (_, i) => ({ ...sample, id: 'trk_bulk' + i,
    record: { ...sample.record, uri: `at://${ME}/fm.plyr.track/bulk${i}`, rkey: 'bulk' + i },
    metadata: { ...sample.metadata, title: String(180 + i * 3), album: null, created_at: `2026-12-19T15:${String(10 + i).padStart(2, '0')}:00Z` },
    media: { ...sample.media, artwork: null }, metrics: { play_count: i % 7, like_count: 0 } }));
  catalog = [...bulk, ...own].sort((a, b) => b.metadata.created_at.localeCompare(a.metadata.created_at));
  return catalog;
}
http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url, API);
    if (url.pathname.endsWith('.listTracks') && url.searchParams.get('artistDid') === ME) {
      const all = await load(), limit = Number(url.searchParams.get('limit') || 20), start = Number(url.searchParams.get('cursor') || 0);
      const more = start + limit < all.length;
      res.setHeader('content-type', 'application/json');
      return res.end(JSON.stringify({ object: 'list', data: all.slice(start, start + limit), has_more: more, next_cursor: more ? String(start + limit) : null }));
    }
    const body = ['GET', 'HEAD'].includes(req.method) ? undefined : await new Promise(r => { const c = []; req.on('data', d => c.push(d)); req.on('end', () => r(Buffer.concat(c))); });
    const headers = { ...req.headers }; delete headers.host; delete headers['accept-encoding'];
    const up = await fetch(API + req.url, { method: req.method, headers, body });
    res.writeHead(up.status, { 'content-type': up.headers.get('content-type') || 'application/json' });
    res.end(Buffer.from(await up.arrayBuffer()));
  } catch (e) { res.writeHead(502); res.end(String(e)); }
}).listen(PORT, () => console.log('wall fixture on', PORT));
