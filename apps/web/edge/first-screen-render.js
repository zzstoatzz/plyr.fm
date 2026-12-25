// @ts-nocheck: bundled into the edge worker by scripts/build-edge.mjs, after the first-screen build
// Renders a page of the app to plain HTML with the app's own components (src/lib/first-screen.ts).
import { DEFAULT_HIDDEN_TAGS } from '../../../packages/core/src/hidden-tags.ts';
import { Server } from '../.svelte-kit/first-screen/output/server/index.js';
import { manifest } from '../.svelte-kit/first-screen/output/server/manifest.js';

let server;
async function ready() {
  const made = new Server(manifest);
  await made.init({ env: {} });
  return made;
}

/** The page's styles and body, with the hidden tags it was drawn with, or null when it isn't a page that drew. */
export async function render(url) {
  const instance = await (server ??= ready().catch(error => { server = undefined; throw error; }));
  const response = await instance.respond(new Request(url), { getClientAddress: () => '127.0.0.1' });
  if (response.status !== 200) return null;
  const html = await response.text();
  const styles = [...html.matchAll(/<link href="([^"]+\.css)" rel="stylesheet">/g)].map(match => match[1]);
  const body = /<div id="app" style="display: contents">([\s\S]*)<\/div>\s*<!-- first-screen -->/.exec(html)?.[1];
  return styles.length && body ? { styles, body, hidden: DEFAULT_HIDDEN_TAGS } : null;
}
