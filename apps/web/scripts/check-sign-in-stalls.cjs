// A server that never answers can't leave sign-in on "redirecting…": each request on the way to the account's host is
// held open in turn. A handle Bluesky is silent about is found another way; anything else ends in words that name the
// trouble, with the handle still typed and the button ready to press again, which works once the server is back.
const assert = require('node:assert/strict');
const { chromium } = require('playwright');
const { setup, serve, close } = require('./fixture-catalog.cjs');

const did = 'did:plc:mztj7zist7lpmn535vyd535u', handle = 'someone.example', host = 'https://pds.example.com';
const cors = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'access-control-expose-headers': '*' };
const LOOKING = "couldn't look up that account right now. try again in a minute.";
const HOST = "pds.example.com isn't answering. try again in a minute.";
const steps = [
  { name: 'Bluesky, for the handle', stalls: ['handle'], after: 4 },
  { name: 'Bluesky and pds.plyr.fm, for the handle', stalls: ['handle', 'backup'], says: LOOKING, after: 16 },
  { name: 'plc.directory', stalls: ['document'], says: LOOKING, after: 16 },
  { name: "the host's own metadata", stalls: ['resource'], says: HOST, after: 16 },
  { name: "the host's sign-in metadata", stalls: ['server'], says: HOST, after: 16 },
  { name: 'the sign-in request', stalls: ['request'], says: HOST, after: 31 },
];

async function stall(browser, origin, { name, stalls, says, after }) {
  const { context, page, errors } = await setup(browser, 390, 844, { phone: true });
  try {
    let silent = new Set(stalls);
    const asked = [];
    const answer = (step, json, status = 200) => route => {
      if (route.request().method() === 'OPTIONS') return route.fulfill({ status: 204, headers: cors });
      asked.push(step);
      return silent.has(step) ? undefined : route.fulfill({ status, json, headers: cors });
    };
    await context.route('https://typeahead.waow.tech/**', route => route.fulfill({ json: { actors: [] }, headers: cors }));
    await context.route('https://public.api.bsky.app/**', answer('handle', { did, handle }));
    await context.route('https://pds.plyr.fm/**', answer('backup', { did }));
    await context.route('https://plc.directory/**', answer('document', { '@context': ['https://www.w3.org/ns/did/v1'], id: did, alsoKnownAs: ['at://' + handle],
      service: [{ id: '#atproto_pds', type: 'AtprotoPersonalDataServer', serviceEndpoint: host }] }));
    await context.route(host + '/.well-known/oauth-protected-resource', answer('resource', { resource: host, authorization_servers: [host] }));
    await context.route(host + '/.well-known/oauth-authorization-server', answer('server', { issuer: host, authorization_endpoint: host + '/oauth/authorize',
      token_endpoint: host + '/oauth/token', pushed_authorization_request_endpoint: host + '/oauth/par', require_pushed_authorization_requests: true,
      response_types_supported: ['code'], grant_types_supported: ['authorization_code', 'refresh_token'], code_challenge_methods_supported: ['S256'],
      token_endpoint_auth_methods_supported: ['none'], dpop_signing_alg_values_supported: ['ES256'], scopes_supported: ['atproto'],
      authorization_response_iss_parameter_supported: true, client_id_metadata_document_supported: true }));
    await context.route(host + '/oauth/par', answer('request', { request_uri: 'urn:ietf:params:oauth:request_uri:one', expires_in: 300 }, 201));
    await context.route(host + '/oauth/authorize?**', route => route.fulfill({ contentType: 'text/html', body: '<h1>the account host</h1>' }));

    await page.clock.install();
    await page.goto(origin + '/login');
    const field = page.locator('#account-handle'), submit = page.locator('section.login button.submit');
    await field.fill(handle);
    await submit.click();
    // a second at a time, so every request made on the way gets its own turn
    const arrived = page.getByRole('heading', { name: 'the account host' });
    const failure = page.locator('section.login [role=alert]');
    for (let second = 0; second < after && !await arrived.or(failure).count(); second++) {
      await page.clock.runFor(1000).catch(() => {});
      await new Promise(resolve => setTimeout(resolve, 60));
    }
    if (says) {
      await failure.waitFor();
      assert.equal(await failure.innerText(), says, name);
      // once the account is found, a chip with its handle stands in for the field
      const kept = await field.count() ? await field.inputValue() : await page.locator('section.login form').innerText();
      assert.ok(kept.includes(handle), `${name}: the handle stays`);
      assert.equal(await submit.isEnabled(), true, `${name}: and can be sent again`);
      await page.screenshot({ path: `${process.env.SCREENS_OUTPUT || '/tmp'}/stalled-${stalls.at(-1)}.png` }).catch(() => {});
      silent = new Set();
      await submit.click();
    }
    await arrived.waitFor();
    assert.deepEqual(errors, [], name);
    console.log(`${name}: ${says ? `"${says}", then signs in once it answers` : `signs in anyway (asked ${[...new Set(asked)].join(', ')})`}`);
  } finally { await context.close(); }
}

(async () => {
  const origin = await serve();
  const browser = await chromium.launch(process.env.CHROMIUM ? { executablePath: process.env.CHROMIUM } : {});
  try { for (const step of steps) await stall(browser, origin, step); }
  finally { await browser.close(); close(); }
})().catch(error => { console.error(error); process.exitCode = 1; });
