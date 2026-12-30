// Adds the link-preview worker to the static build: `build/_worker.js` (Cloudflare
// Pages "advanced mode") and `build/_routes.json`, which sends only the shareable
// pages and /oembed through it. Everything else stays a plain static asset. The worker also
// carries the first-screen build, which draws home ahead of the app (edge/first-screen.js).
import { createHash } from 'node:crypto';
import { copyFile, cp, readFile, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { extname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

const api = (process.env.PUBLIC_API_URL || 'https://api.plyr.fm').replace(/\/$/, '');
const site = (process.env.PUBLIC_SITE_URL || 'https://plyr.fm').replace(/\/$/, '');
const source = await readFile(new URL('../edge/link-preview.js', import.meta.url), 'utf8');
const playlists = JSON.parse(await readFile(new URL('../edge/legacy-playlists.json', import.meta.url), 'utf8'));
const llms = await readFile(new URL('../edge/llms.txt', import.meta.url), 'utf8');
for (const placeholder of ["'__PLYR_API_ORIGIN__'", "'__PLYR_SITE_ORIGIN__'", '/* legacy-playlists */ {}', "/* llms-txt */ ''"]) {
  if (!source.includes(placeholder)) throw new Error(`link-preview.js lost its ${placeholder} placeholder`);
}
const preview = source.replace("'__PLYR_API_ORIGIN__'", () => JSON.stringify(api)).replace("'__PLYR_SITE_ORIGIN__'", () => JSON.stringify(site)).replace('/* legacy-playlists */ {}', () => JSON.stringify(playlists)).replace("/* llms-txt */ ''", () => JSON.stringify(llms));

// the first-screen build names its styles by content too; put in any the app's own build doesn't have
const styles = new URL('../.svelte-kit/first-screen/output/client/_app/immutable/assets/', import.meta.url);
await cp(styles, new URL('../build/_app/immutable/assets/', import.meta.url), { recursive: true, filter: file => !extname(file) || file.endsWith('.css') });
const version = createHash('sha256').update(await readFile(new URL('../build/index.html', import.meta.url))).digest('hex').slice(0, 12);
// jpeg-js ends in a Node Buffer, which the worker doesn't have
const plainBytes = {
  name: 'plain bytes',
  setup: ({ onLoad }) => onLoad({ filter: /jpeg-js\/lib\/encoder\.js$/ }, async ({ path }) => {
    const code = await readFile(path, 'utf8'), ending = 'return Buffer.from(byteout)';
    if (!code.includes(ending)) throw new Error('jpeg-js no longer ends in a Buffer: drop this step');
    return { contents: code.replace(ending, 'return Uint8Array.from(byteout)') };
  })
};
await build({
  stdin: {
    contents: `${preview}
import { render } from './first-screen-render.js';
import { draw } from './draw.js';
import { loadIconPack } from '../../../packages/core/src/icon-packs.ts';
useFirstScreen(render, ${JSON.stringify(version)});
useDrawing((plan, { waveform }) => draw(plan, { waveform, wasm: () => import('./resvg.wasm').then(module => module.default) }), loadIconPack);
`,
    resolveDir: fileURLToPath(new URL('../edge', import.meta.url))
  },
  outfile: fileURLToPath(new URL('../build/_worker.js', import.meta.url)),
  bundle: true, format: 'esm', target: 'es2022', minify: true, external: ['node:*', 'cloudflare:*', './resvg.wasm'], logLevel: 'warning', plugins: [plainBytes]
});
// what draws links' pictures. wrangler sends it along with the worker, which only reads it when a picture is asked for
await copyFile(createRequire(import.meta.url).resolve('@resvg/resvg-wasm/index_bg.wasm'), new URL('../build/resvg.wasm', import.meta.url));
// a missing app file answers 404 here. without this Pages sends the app's own page with a 200, and browsers keep it as the script
await writeFile(new URL('../build/_app/404.html', import.meta.url), '<!doctype html><title>not found</title>not found\n');
await writeFile(
  new URL('../build/_routes.json', import.meta.url),
  JSON.stringify({ version: 1, include: ['/', '/app', '/atlas', '/radio', '/radio/*', '/track/*', '/u/*', '/album/*', '/playlist/*', '/tag/*', '/jam/*', '/icon-packs/*', '/oembed', '/og/*', '/embed/playlist/*', '/embed/album/*', '/robots.txt', '/sitemap.xml', '/llms.txt', '/.well-known/apple-app-site-association', '/liked/*', '/for-you', '/activity', '/record', '/costs', '/profile/*', '/portal/*', '/at/*', '/oauth-native-client-metadata.json'], exclude: [] }, null, 2) + '\n'
);
console.log(`link previews: build/_worker.js reads ${api}, maps ${Object.keys(playlists).length} production playlist ids`);
