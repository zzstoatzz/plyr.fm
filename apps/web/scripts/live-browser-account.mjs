import assert from 'node:assert/strict';

export const app = 'https://plyr.fm';
const coordinator = 'https://jams.next.plyr.fm';

/**
 * Dedicated accounts accept the current terms before a check signs in, so the terms prompt never covers the page
 * under test. Recorded with the coordinator as the account itself; accepting again keeps the first time.
 */
async function acceptTerms(pds, handle, password) {
  const xrpc = (method, init) => fetch(new URL(`/xrpc/${method}`, pds), { redirect: 'error', signal: AbortSignal.timeout(10000), ...init });
  const created = await xrpc('com.atproto.server.createSession', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ identifier: handle, password }) });
  assert.ok(created.ok, `could not sign the dedicated account in to accept the terms (${created.status})`);
  const { accessJwt, refreshJwt } = await created.json();
  try {
    const terms = async accept => {
      const auth = new URLSearchParams({ aud: 'did:web:api.plyr.fm#plyr_jams', lxm: 'fm.plyr.next.jam.join' });
      const service = await xrpc(`com.atproto.server.getServiceAuth?${auth}`, { headers: { authorization: `Bearer ${accessJwt}` } });
      assert.ok(service.ok, `could not authorize the terms request (${service.status})`);
      const { token } = await service.json();
      const response = await fetch(coordinator + '/v1/terms', { method: 'POST', headers: { 'content-type': 'application/json' }, signal: AbortSignal.timeout(10000),
        body: JSON.stringify({ serviceToken: token, source: 'web', ...(accept ? { accept } : {}) }) });
      // a coordinator from before terms acceptance (a PR's checks run against the deployed one) has nothing to accept
      if (response.status === 404) return null;
      assert.ok(response.ok, `the coordinator answered the terms request with ${response.status}`);
      return response.json();
    };
    const status = await terms();
    if (!status) return;
    const { current, accepted } = status;
    if (accepted !== current) assert.equal((await terms(current)).accepted, current, 'the terms acceptance did not stick');
  } finally {
    await xrpc('com.atproto.server.deleteSession', { method: 'POST', headers: { authorization: `Bearer ${refreshJwt}` } }).catch(() => {});
  }
}

// what each page asked for on its way to the account host, so a sign-in that stops says which server went quiet
const signInTrail = new WeakMap();
function watchSignIn(page) {
  if (signInTrail.has(page)) return;
  const requests = new Map();
  page.on('request', request => requests.set(request, { start: Date.now() }));
  page.on('requestfinished', request => { const seen = requests.get(request); if (seen) seen.end = Date.now(); });
  page.on('requestfailed', request => { const seen = requests.get(request); if (seen) Object.assign(seen, { end: Date.now(), failed: request.failure()?.errorText }); });
  signInTrail.set(page, () => [...requests].filter(([request, { end }]) => !end || ['fetch', 'xhr', 'document'].includes(request.resourceType()))
    .map(([request, { start, end, failed }]) => {
      const url = new URL(request.url());
      return `  ${end ? `${end - start} ms${failed ? ', ' + failed : ''}` : `NO ANSWER after ${Date.now() - start} ms`}: ${request.method()} ${url.host}${url.pathname}`;
    }));
}

export async function browserAccount(handle, password, pdsUrl) {
  assert.ok(handle && password && pdsUrl, 'missing dedicated account credentials');
  const pds = new URL(pdsUrl);
  assert.ok(pds.protocol === 'https:' && !pds.username && !pds.password, 'invalid dedicated account host');
  const discovery = await fetch(new URL('/.well-known/oauth-authorization-server', pds), { redirect: 'error', signal: AbortSignal.timeout(10000) });
  assert.ok(discovery.ok, 'could not discover the dedicated authorization server');
  const { issuer, authorization_endpoint: authorize, revocation_endpoint: revoke } = await discovery.json();
  assert.ok(issuer === pds.origin && new URL(authorize).origin === issuer && new URL(revoke).origin === issuer, 'unexpected authorization server metadata');
  await acceptTerms(pds, handle, password);

  async function signIn(page, step, link = 'sign in') {
    // a zds sign-in page can paint a WebGL scene (its skins do). Headless CI
    // renders it in software, which at desktop widths starves the page until
    // clicks time out. Without a WebGL context the PDS serves its plain paper
    // page; this applies to the PDS origin only.
    await page.addInitScript((origin) => {
      if (location.origin !== origin) return;
      const getContext = HTMLCanvasElement.prototype.getContext;
      HTMLCanvasElement.prototype.getContext = function (type, ...rest) {
        return /webgl/i.test(type) ? null : getContext.call(this, type, ...rest);
      };
    }, issuer);
    step('opening sign-in');
    await page.locator('main').getByRole('link', { name: link, exact: true }).click();
    step('typing the handle on the sign-in page');
    // by id, so copy changes to the label don't break live sign-in mid-deploy
    await page.locator('#account-handle').fill(handle);
    watchSignIn(page);
    await page.locator('main form button[type=submit]').click();
    await approve(page, step);
  }

  /** on the account host's own pages: the password if it wants one, then yes to what plyr.fm asked for */
  async function approve(page, step = () => {}) {
    step('redirecting to the dedicated PDS');
    const trail = signInTrail.get(page);
    try { await page.waitForURL(url => url.origin + url.pathname === authorize); }
    catch (error) {
      if (trail) error.message += `\nrequests since pressing sign in:\n${trail().join('\n') || '  none'}`;
      throw error;
    }
    step('opening the PDS password prompt');
    const passwordInput = page.locator('input[name=password]:visible');
    const passwordMode = page.getByText(/^(use password(?: instead)?)$/i).filter({ visible: true });
    await passwordInput.or(passwordMode).first().waitFor();
    if (await passwordMode.first().isVisible()) await passwordMode.first().click();
    const identifier = page.locator('input[name=username]:visible');
    if (await identifier.count()) await identifier.fill(handle);
    step('entering the PDS password');
    await passwordInput.fill(password);
    const providerSignIn = page.getByRole('button', { name: 'Sign in', exact: true });
    if (await providerSignIn.isVisible()) await providerSignIn.click();
    step('approving the PDS consent');
    // a PDS that remembers an earlier approval for this client returns straight to the app
    const allow = page.getByRole('button', { name: /^(authorize|allow)$/i });
    const returned = page.waitForURL(url => url.origin === app, { waitUntil: 'commit' }).then(() => 'returned', () => null);
    if (await Promise.race([allow.waitFor().then(() => 'consent', () => null), returned]) === 'consent') await allow.click();
  }

  async function signOut(page, destination) {
    await page.goto(app + '/settings', { waitUntil: 'domcontentloaded' });
    const signOutButton = page.getByRole('button', { name: 'sign out', exact: true });
    const signedOut = page.locator('main').getByRole('link', { name: 'sign in', exact: true });
    await signOutButton.or(signedOut).first().waitFor();
    if (!await signOutButton.isVisible()) return;
    await Promise.all([
      page.waitForResponse(response => response.url() === revoke && response.request().method() === 'POST' && response.ok()),
      signOutButton.click()
    ]);
    await page.waitForURL(app + '/');
    await page.waitForFunction(() => new Promise((resolve, reject) => {
      const open = indexedDB.open('@atproto-oauth-client');
      open.onerror = () => reject(open.error);
      open.onsuccess = () => {
        const db = open.result;
        const count = db.transaction('session').objectStore('session').count();
        db.close();
        count.onerror = () => reject(count.error);
        count.onsuccess = () => resolve(count.result === 0);
      };
    }));
    await page.goto(app + destination, { waitUntil: 'domcontentloaded' });
    // signed-out settings has no sign-in link in main, only the sidebar's
    await page.getByRole('link', { name: 'sign in', exact: true }).first().waitFor();
  }

  return { pds, signIn, approve, signOut };
}
