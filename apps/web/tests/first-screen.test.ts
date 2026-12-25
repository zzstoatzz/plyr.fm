import test from 'node:test';
import assert from 'node:assert/strict';
import { firstScreen, withFirstScreen, SLOT } from '../edge/first-screen.js';

const url = new URL('https://plyr.fm/');
const page = { hidden: ['ai'], styles: ['/a.css'], body: '<main>tracks $& here</main><script type="application/json" id="first-answers">{"at":1}</script>' };
const styleSheet = async (href: string) => `/* ${href} */`;
function edge() {
  const behind: Promise<unknown>[] = [], kept = new Map<string, Response>();
  return {
    behind,
    ctx: { waitUntil: (work: Promise<unknown>) => { behind.push(work); } },
    cache: { match: async (key: Request) => kept.get(key.url)?.clone(), put: async (key: Request, answer: Response) => { kept.set(key.url, answer); } },
    age: async (ms: number) => { for (const [key, answer] of kept) kept.set(key, new Response(await answer.text(), { headers: { 'x-drawn': String(Date.now() - ms) } })); }
  };
}

test('a drawn page is kept, and an old one is served while the next is drawn behind it', async () => {
  const { ctx, cache, age, behind } = edge();
  let drawn = 0;
  const render = async () => { drawn++; return page; };
  const first = await firstScreen(url, 'v1', render, ctx, styleSheet, cache);
  assert.match(first, /^<style id="first-styles">\/\* \/a\.css \*\//);
  assert.ok(first.includes('tracks $& here'));
  assert.ok(first.endsWith('id="first-answers">{"at":1}</script>'), 'the answers go last');
  assert.equal(await firstScreen(url, 'v1', render, ctx, styleSheet, cache), first);
  assert.equal(drawn, 1);
  await age(61_000);
  await firstScreen(url, 'v1', render, ctx, styleSheet, cache);
  assert.equal(behind.length, 1);
  await behind[0];
  assert.equal(drawn, 2);
});

test('another release never gets this one\'s page', async () => {
  const { ctx, cache } = edge();
  let drawn = 0;
  const render = async () => { drawn++; return page; };
  await firstScreen(url, 'v1', render, ctx, styleSheet, cache);
  await firstScreen(url, 'v2', render, ctx, styleSheet, cache);
  assert.equal(drawn, 2);
});

test('the shell goes out before the page is drawn, and alone when it can\'t be', async () => {
  const shell = () => new Response(`<head></head>${SLOT}</body>`, { headers: { etag: '"shell"' } });
  let finish = (_: typeof page) => {};
  const { ctx } = edge();
  const answer = await withFirstScreen(shell(), url, 'v1', () => new Promise(done => { finish = done; }), ctx, styleSheet);
  const reader = answer.body!.getReader(), read = async () => new TextDecoder().decode((await reader.read()).value);
  assert.equal(await read(), '<head></head>');
  finish(page);
  assert.match(await read(), /id="first-screen" hidden>.*<main>.*<\/body>$/s);
  assert.equal(answer.headers.get('etag'), null, 'the shell\'s etag does not name this page');

  for (const render of [async () => null, async () => { throw new Error('api down'); }])
    assert.equal(await (await withFirstScreen(shell(), url, 'v1', render, edge().ctx, styleSheet)).text(), '<head></head></body>');
});
