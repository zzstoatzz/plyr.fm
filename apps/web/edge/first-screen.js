// @ts-nocheck: plain JS, bundled into the edge worker by scripts/build-edge.mjs
// Sends the first screen of a page ahead of the app (src/lib/first-screen.ts): the shell goes out at once so the
// app starts downloading, and the painted page follows as soon as it's known. It is the same for everyone who
// gets it, so each Cloudflare location keeps its last one; the browser decides whether to show it (`paint`).
import { covers, paint } from './first-screen-browser.js';

export const SLOT = '<!-- first-screen -->';
const FRESH_MS = 60_000;
// past this the page would open on old tracks and change under you
const KEEP_MS = 10 * 60_000;
const WAIT_MS = 1_500;

// the painted page is on screen while the app mounts unseen beside it. its rows are contained as the app's are
// (src/lib/rest-off-screen.ts), which decides the pixel their text lands on
const BESIDE = 'html[data-painted] #boot { display: none; } html[data-painted] #app { display: block !important; position: absolute; inset: 0 0 auto; visibility: hidden; } #first-screen [data-track-id] { contain: layout style paint; }';

/** `styles` are the css itself, so the first paint waits for nothing else. The app's answers go last, behind what people see. */
export function fragment({ styles, body: page, hidden }) {
  const answers = /<script type="application\/json" id="first-answers">[^<]*<\/script>/.exec(page)?.[0] ?? '';
  const body = page.replace(answers, () => '');
  return `<style id="first-styles">${[...styles, BESIDE].join('\n')}</style>`
    + `<div id="first-screen" hidden><script>(${paint})(${JSON.stringify(hidden)})</script>${body}</div><script>(${covers})()</script>${answers}`;
}

/** The page's fragment from this location's cache, else drawn now; an old one is drawn again behind the answer. */
export async function firstScreen(url, version, render, ctx, styleSheet, cache = globalThis.caches?.default) {
  const key = new Request(`${url.origin}/__first-screen${url.pathname}?v=${version}`);
  const draw = async () => {
    const page = await render(url);
    if (!page) return null;
    const html = fragment({ ...page, styles: await Promise.all(page.styles.map(styleSheet)) });
    await cache?.put(key, new Response(html, { headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': `public, max-age=${KEEP_MS / 1000}`, 'x-drawn': String(Date.now()) } }));
    return html;
  };
  const kept = await cache?.match(key);
  if (!kept) return draw();
  if (Date.now() - Number(kept.headers.get('x-drawn')) > FRESH_MS) ctx.waitUntil(draw().catch(() => {}));
  return kept.text();
}

/** The shell with the first screen streamed in after the app's own scripts. Without one, the shell as it is. */
export async function withFirstScreen(shell, url, version, render, ctx, styleSheet) {
  const drawing = firstScreen(url, version, render, ctx, styleSheet).catch(error => { console.error(`no first screen for ${url.pathname}: ${error?.message ?? error}`); return null; });
  // the drawing finishes (and is kept) even when this page stops waiting for it
  ctx.waitUntil(drawing);
  const html = await shell.text();
  const at = html.indexOf(SLOT);
  const headers = new Headers(shell.headers);
  for (const name of ['content-length', 'etag', 'last-modified']) headers.delete(name);
  headers.set('content-type', 'text/html; charset=utf-8');
  headers.set('cache-control', 'public, max-age=0, must-revalidate');
  if (at < 0) return new Response(html, { headers });
  const { readable, writable } = new TransformStream();
  const writer = writable.getWriter(), encoder = new TextEncoder();
  ctx.waitUntil((async () => {
    await writer.write(encoder.encode(html.slice(0, at)));
    const drawn = await Promise.race([drawing, new Promise(done => setTimeout(done, WAIT_MS, null))]);
    await writer.write(encoder.encode((drawn ?? '') + html.slice(at + SLOT.length)));
    await writer.close();
  })().catch(() => {}));
  return new Response(readable, { headers });
}
