// The sign-in page never sits in front of someone already signed in for nothing: signed in, it says
// "sign in again" with their handle (the way to a permission the session lacks), and an account change
// after it settles (a switch, a restore finishing late) moves on to where it was going.
// Needs the dev server: `npx vite dev --port 5174 --host 127.0.0.1`.
const assert = require('node:assert/strict');
const { chromium } = require('playwright');

const app = process.env.LOGIN_APP || 'http://127.0.0.1:5174';
const accounts = { 'did:plc:loginone': 'one.test', 'did:plc:logintwo': 'two.test' };

(async () => {
  const browser = await chromium.launch(process.env.CHROMIUM ? { executablePath: process.env.CHROMIUM } : {});
  try {
    const context = await browser.newContext({ viewport: { width: 390, height: 844 } });
    await context.route('https://plc.directory/**', route => {
      const did = new URL(route.request().url()).pathname.slice(1);
      return route.fulfill({ json: { id: did, alsoKnownAs: ['at://' + accounts[did]], service: [] }, headers: { 'access-control-allow-origin': '*' } });
    });
    await context.route(/^https:\/\/(api\.next\.plyr\.fm|api\.plyr\.fm|jams\.next\.plyr\.fm|typeahead\.waow\.tech|images\.plyr\.fm|cdn\.bsky\.app|public\.api\.bsky\.app)\//,
      route => route.fulfill({ json: { data: [], has_more: false, actors: [] }, headers: { 'access-control-allow-origin': '*' } }));
    const page = await context.newPage();
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    const heading = page.getByRole('heading', { level: 1 });
    const field = page.locator('#account-handle');
    const signInAs = did => page.evaluate(did => import('/src/lib/auth.ts').then(({ auth }) =>
      auth.setAuth(did, { handle: () => Promise.resolve(new Response('{}')) }, 'atproto')), did);
    // client-side, as the app's own links go, so the session stays
    const follow = href => page.evaluate(href => { const link = Object.assign(document.createElement('a'), { href }); document.body.append(link); link.click(); }, href);

    await page.goto(app + '/login?return_to=%2Fsettings');
    await page.waitForFunction(() => import('/src/lib/auth.ts').then(({ auth }) => auth.getAuth().ready));
    assert.equal(await heading.innerText(), 'sign in to plyr.fm');
    // a session that turns up after the page settled (restored late, or switched to) moves on
    await signInAs('did:plc:loginone');
    await page.waitForURL(url => url.pathname === '/settings');

    // signed in, a "sign in again" link lands on a page that says so, with the handle in place
    await follow('/login?return_to=%2Fupload');
    await page.waitForURL(url => url.pathname === '/login');
    await heading.filter({ hasText: 'sign in again' }).waitFor();
    assert.match(await page.locator('section.login form').innerText(), /signed in as @one\.test/);
    assert.equal(await field.inputValue(), 'one.test');
    // switching accounts from here leaves for where it was going
    await signInAs('did:plc:logintwo');
    await page.waitForURL(url => url.pathname === '/upload');

    // adding an account starts empty, and switching to one already held moves on too
    await follow('/login?addAccount=1&return_to=%2Fsettings');
    await heading.filter({ hasText: 'add an account' }).waitFor();
    assert.equal(await field.inputValue(), '');
    await signInAs('did:plc:loginone');
    await page.waitForURL(url => url.pathname === '/settings');

    assert.deepEqual(errors, []);
    console.log('sign-in page: signed out asks to sign in, signed in says "sign in again" with the handle, an account change moves on');
  } finally { await browser.close(); }
})().catch(error => { console.error(error); process.exitCode = 1; });
