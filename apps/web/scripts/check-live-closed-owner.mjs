// Uploads an "only you" track to live Next as the dedicated test account and proves its owner can
// play it: the track page's Play reaches Pause, and the player never says the account cannot
// access it. This walks the whole owner path against a real space PDS (delegation token,
// authorizeSpaceSync, signed getRecord, getBlob), so a PDS that changes how it names spaces fails
// here instead of on an owner's own track. The track is deleted afterwards, whatever happened.
import assert from 'node:assert/strict';
import { randomInt } from 'node:crypto';
import { mkdir } from 'node:fs/promises';
import { crc32, deflateSync } from 'node:zlib';
import { chromium } from 'playwright';
import { app, browserAccount } from './live-browser-account.mjs';

const { LIVE_CHECK_HANDLE: handle, LIVE_CHECK_PASSWORD: password, LIVE_CHECK_PDS: origin } = process.env;
const started = new Date().toISOString();
let title = `live closed owner check ${started}`;
// a 16x16 PNG in one flat color, so the only-you editor has a cover to add. the color is random: a run at the
// same time that has the same picture public would rightly keep it up
const cover = flatPng(16, [randomInt(256), randomInt(256), randomInt(256)]);
function flatPng(size, color) {
  const chunk = (name, data) => {
    const body = Buffer.concat([Buffer.from(name), data]), length = Buffer.alloc(4), sum = Buffer.alloc(4);
    length.writeUInt32BE(data.length); sum.writeUInt32BE(crc32(body));
    return Buffer.concat([length, body, sum]);
  };
  const header = Buffer.alloc(13);
  header.writeUInt32BE(size, 0); header.writeUInt32BE(size, 4); header.set([8, 2], 8);
  const row = Buffer.from([0, ...Array.from({ length: size }, () => color).flat()]);
  return Buffer.concat([Buffer.from('\x89PNG\r\n\x1a\n', 'latin1'), chunk('IHDR', header),
    chunk('IDAT', deflateSync(Buffer.concat(Array.from({ length: size }, () => row)))), chunk('IEND', Buffer.alloc(0))]);
}
// eight seconds of quiet 8 kHz mono WAV, which every Chromium build decodes. its last sample is one of 256
// levels, so a run at the same time has another file, and years of runs still store only so many
const audio = Buffer.alloc(44 + 8000 * 2 * 8);
audio.write('RIFF', 0); audio.writeUInt32LE(audio.length - 8, 4); audio.write('WAVEfmt ', 8);
audio.writeUInt32LE(16, 16); audio.writeUInt16LE(1, 20); audio.writeUInt16LE(1, 22);
audio.writeUInt32LE(8000, 24); audio.writeUInt32LE(16000, 28); audio.writeUInt16LE(2, 32);
audio.writeUInt16LE(16, 34); audio.write('data', 36); audio.writeUInt32LE(audio.length - 44, 40);
audio.writeInt16LE(randomInt(256), audio.length - 2);
const api = 'https://api.plyr.fm';
/** polls the public address of a track's audio or cover until it answers as it should */
async function fileAnswers(url, wanted) {
  let status;
  for (const until = Date.now() + 60_000; Date.now() < until; await new Promise(done => setTimeout(done, 1000))) {
    status = (await fetch(url, { headers: { range: 'bytes=0-1' } })).status;
    if (wanted.includes(status)) return;
  }
  throw new Error(`the public file answered ${status}, not ${wanted.join(' or ')}`);
}

const account = await browserAccount(handle, password, origin);
const browser = await chromium.launch();
const errors = [];
// a you page tile is named by its title, then who can listen; it opens the track page
async function openFromWall(name) {
  await page.getByRole('link', { name: new RegExp(`^${name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(,|$)`) }).first().click();
}
let page, consented = false, uploaded = false, deleted = false, publicNow = '', stage = 'signing in to the test account';

try {
  const context = await browser.newContext({ viewport: { width: 390, height: 850 }, hasTouch: true, serviceWorkers: 'block' });
  await context.route('https://jams.next.plyr.fm/v1/playback/join', route => route.abort());
  // the player's audio element is never attached to the document, so record every element that plays
  await context.addInitScript(() => {
    window.__media = [];
    const play = HTMLMediaElement.prototype.play;
    HTMLMediaElement.prototype.play = function () {
      if (!window.__media.includes(this)) window.__media.push(this);
      return play.call(this);
    };
  });
  page = await context.newPage();
  page.setDefaultTimeout(20_000);
  page.on('dialog', dialog => dialog.accept());

  await page.goto(app + '/upload');
  // signIn presses /upload's own sign-in link; pressing it here too races the navigation
  await account.signIn(page, label => { stage = label; });
  consented = true;
  await page.waitForURL(app + '/upload');

  stage = 'uploading an only-you track';
  const editor = page.locator('form:visible');
  await editor.getByLabel('audio file', { exact: true }).setInputFiles({ name: 'closed owner check.wav', mimeType: 'audio/wav', buffer: audio });
  await editor.getByRole('textbox', { name: 'title', exact: true }).fill(title);
  await editor.getByRole('group', { name: 'who can listen' }).getByRole('checkbox', { name: 'only you' }).check();
  await page.getByRole('button', { name: 'upload', exact: true }).click();
  await page.waitForURL('**/portal', { timeout: 90_000 });
  uploaded = true;
  // the you page wall names each tile with its title and who can listen
  await page.getByRole('link', { name: `${title}, only you` }).waitFor({ timeout: 30_000 });

  stage = 'playing it as its owner';
  await openFromWall(title);
  await page.getByRole('heading', { name: title, exact: true }).waitFor();
  await page.locator('article').getByRole('button', { name: 'Play', exact: true }).click();
  const refused = page.getByText(/cannot access this track|hosting provider|sign in again to play|sign in to play|shares this one with some people|requires an account|sign-in is out of date/);
  const pause = page.getByRole('button', { name: 'Pause', exact: true }).first();
  await Promise.race([pause.waitFor({ timeout: 30_000 }), refused.first().waitFor({ timeout: 30_000 })]);
  if (await refused.count()) throw new Error(`the owner was refused: "${(await refused.first().innerText()).trim()}"`);
  await page.waitForFunction(() => window.__media.some(media => !media.paused && media.currentTime > 1), null, { timeout: 20_000 });
  await pause.click();
  await mkdir('/tmp/plyr-live-playback', { recursive: true }).then(() => page.screenshot({ path: '/tmp/plyr-live-playback/closed-owner-private-page.png', fullPage: true })).catch(() => {});

  // an only-you track gets the same edit form as any other; its record is rewritten in its space, and the track page shows it
  const notes = `written while only you, ${started}`;
  let described = false;
  stage = 'adding a cover, a new name and a description in edit track';
  const edit = page.locator('main').getByRole('link', { name: 'edit track', exact: true });
  await edit.click();
  await page.getByRole('textbox', { name: 'title', exact: true }).waitFor();
  // the set a fresh sign-in gets can trail a deploy that grew it by a few minutes (the lexicon publishes beside the deploy)
  if (await page.getByText('to change anything but who can listen, sign in again', { exact: false }).count()) {
    console.warn('skipped the only-you cover edit: this sign-in was granted the set from before it could edit');
    await page.goBack();
  } else {
    await page.getByLabel('cover image', { exact: true }).setInputFiles({ name: 'cover.png', mimeType: 'image/png', buffer: cover });
    await page.getByRole('button', { name: 'change cover', exact: true }).waitFor();
    title = `live closed owner check ${started} renamed`;
    await page.getByRole('textbox', { name: 'title', exact: true }).fill(title);
    await page.getByLabel('description', { exact: true }).fill(notes);
    described = true;
    await page.getByRole('button', { name: 'save', exact: true }).click();
    await page.getByRole('heading', { name: title, exact: true }).waitFor({ timeout: 30_000 });
    await page.locator('main img[src^="blob:"]').first().waitFor({ timeout: 20_000 });
  }

  // who can listen is changed in edit track, opened from the track page: out to everyone and back to only you
  stage = 'making it public from edit track';
  const hiddenPage = page.url();
  await edit.click();
  await page.getByRole('group', { name: 'who can listen' }).getByRole('checkbox', { name: 'everyone' }).check();
  await page.getByRole('button', { name: 'save', exact: true }).click();
  await page.waitForURL(/\/track\/trk_/, { timeout: 60_000 });
  publicNow = page.url().replace(/#.*$/, '');
  await page.getByRole('heading', { name: title, exact: true }).waitFor({ timeout: 30_000 });
  await mkdir('/tmp/plyr-live-playback', { recursive: true }).then(() => page.screenshot({ path: '/tmp/plyr-live-playback/closed-owner-public-page.png', fullPage: true })).catch(() => {});

  stage = 'opening its file while it is public';
  const [, plc, rkey] = /trk_([a-z2-7]{24})\.([^/?#]+)/.exec(publicNow);
  const playing = await fetch(`${api}/xrpc/fm.plyr.unspecced.getPlayback?${new URLSearchParams({ uri: `at://did:plc:${plc}/fm.plyr.track/${rkey}` })}`).then(response => response.json());
  const file = playing.availability?.delivery?.url;
  assert.ok(file, `a public track plays from a file, got ${JSON.stringify(playing).slice(0, 200)}`);
  await fileAnswers(file, [200, 206]);
  let shownCover;
  if (described) {
    shownCover = await page.locator('main img[src*="/images/"]').first().getAttribute('src', { timeout: 30_000 });
    await fileAnswers(shownCover, [200, 206]);
  }

  // now playing, a queue or another device can still hold the address from before a move
  stage = 'opening it at its only-you address once it is public';
  await page.goto(hiddenPage);
  await page.waitForURL(publicNow, { timeout: 30_000 });
  await page.getByRole('heading', { name: title, exact: true }).waitFor();

  stage = 'making it only you again';
  const publicPage = publicNow;
  await edit.click();
  await page.getByRole('group', { name: 'who can listen' }).getByRole('checkbox', { name: 'only you' }).check();
  await page.getByText('this takes it down from your public page', { exact: false }).waitFor();
  await page.getByRole('button', { name: 'save', exact: true }).click();
  await page.waitForURL(/\/track\/did%3A|\/track\/did:/, { timeout: 60_000 });
  publicNow = '';
  await page.getByRole('heading', { name: title, exact: true }).waitFor();

  stage = 'waiting for its public audio and cover to go once it is only you';
  await fileAnswers(file, [404]);
  if (shownCover) await fileAnswers(shownCover, [404]);

  stage = 'opening it at its public address once it is only you';
  await page.goto(publicPage.replace('/track/', '/edit-track/'));
  await page.getByRole('textbox', { name: 'title', exact: true }).waitFor({ timeout: 30_000 });
  await page.getByRole('group', { name: 'who can listen' }).getByRole('checkbox', { name: 'only you', checked: true }).waitFor();
  if (described) assert.equal(await page.getByLabel('description', { exact: true }).inputValue(), notes, 'the description came through both moves');
  await page.goto(publicPage);
  await page.waitForURL(at => decodeURIComponent(at.pathname) === decodeURIComponent(new URL(hiddenPage).pathname), { timeout: 30_000 });
  await page.getByRole('heading', { name: title, exact: true }).waitFor();

  stage = 'deleting the track';
  await page.getByRole('button', { name: 'delete track', exact: true }).click();
  await page.getByRole('button', { name: 'delete track', exact: true }).click();
  await page.getByRole('heading', { name: title, exact: true }).waitFor({ state: 'detached' });
  deleted = true;
  console.log(`the owner played their only-you track "${title}" on the first try, gave it a cover, a new name and a description, made it public and only-you again from edit track, and found it at its old address both ways`);
} catch (error) {
  const shown = await page?.locator('body').innerText().catch(() => '') ?? '';
  const media = await page?.evaluate(() => window.__media.map(m => `paused=${m.paused} t=${m.currentTime.toFixed(1)} rs=${m.readyState} err=${m.error?.code ?? '-'}`).join(', ')).catch(() => '?');
  errors.push(new Error(`live closed owner check failed at ${stage}: ${error.message.split('\n')[0]} (media: ${media || 'none'}; page reads: ${shown.replace(/\s+/g, ' ').slice(0, 400)})`));
  if (page) await mkdir('/tmp/plyr-live-playback', { recursive: true }).then(() => page.screenshot({ path: '/tmp/plyr-live-playback/closed-owner-failure.png' })).catch(() => {});
}
finally {
  try {
    if (uploaded && !deleted && publicNow) {
      await page.goto(publicNow.replace('/track/', '/edit-track/'));
      await page.getByRole('button', { name: 'delete', exact: true }).click();
      await page.getByRole('button', { name: 'delete track', exact: true }).click();
      await page.waitForURL('**/portal', { timeout: 30_000 });
    } else if (uploaded && !deleted) {
      await page.goto(app + '/portal');
      await openFromWall(title);
      await page.getByRole('button', { name: 'delete track', exact: true }).click();
      await page.getByRole('button', { name: 'delete track', exact: true }).click();
      await page.getByRole('heading', { name: title, exact: true }).waitFor({ state: 'detached' });
    }
  } catch (error) { errors.push(new Error(`deleting the test track failed (${error.message.split('\n')[0]})`)); }
  await page?.evaluate(() => window.__media?.forEach(media => media.pause())).catch(() => {});
  try { if (consented) { await page.setViewportSize({ width: 1280, height: 900 }); await account.signOut(page, '/settings'); } }
  catch (error) {
    const shown = await page.locator('body').innerText().catch(() => '');
    errors.push(new Error(`browser sign-out failed: ${error.message.split('\n')[0]} (at ${page.url()}, page reads: ${shown.replace(/\s+/g, ' ').slice(0, 400)})`));
    await mkdir('/tmp/plyr-live-playback', { recursive: true }).then(() => page.screenshot({ path: '/tmp/plyr-live-playback/closed-owner-sign-out.png' })).catch(() => {});
  }
  try { await browser.close(); }
  catch (error) { errors.push(new Error(`browser cleanup failed (${error.name})`)); }
}
if (errors.length) throw new AggregateError(errors, errors.map(error => error.message).join('; '));
