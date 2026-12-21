import { mkdirSync, readFileSync, writeFileSync, existsSync, rmSync } from 'node:fs';
import { createServer } from 'node:http';
import { spawn } from 'node:child_process';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { NodeOAuthClient, buildAtprotoLoopbackClientMetadata, type NodeSavedSession, type NodeSavedState, type OAuthSession } from '@atproto/oauth-client-node';
import { createAuthConfig } from '../../core/src/auth-config.ts';
import { ApiError, createApi, type Track } from '../../core/src/api.ts';
import { resolveHandle, signsUnderHeldNames } from '../../core/src/auth-state.ts';
import { preferenceTransport } from '../../core/src/preference-transport.ts';
import { readSelling, normalizeLink, storeName, withBuyLink } from '../../core/src/selling.ts';
import { openProviders, receiptProvider, type ReceiptProvider, type StoreProduct } from '../../core/src/access/providers.ts';
import { findStorefront, publicRecords, shopHandle, storeProducts, withStore, withoutStore, productDetail, productLine } from '../../core/src/access/stores.ts';
import { listPolicies, memberDid } from '../../core/src/access/policy-read.ts';
import { trackSpace, formatPrice, type Policy } from '../../core/src/access/policy.ts';
import { trackAudience } from '../../core/src/access/audience.ts';
import { agentTrackMoves } from '../../core/src/access/move-agent.ts';
import { UsageError, describeChange, findTrack, parseArgs, readTarget, ruleLine } from './plan.ts';

// plyr-artist: an artist's own agent sets up their plyr.fm account with this,
// signed in as the artist through their PDS with only the permissions below.
// every change to who can listen is a dry run until --confirm.

const VERSION = '0.5.0';
const config = createAuthConfig({});
const { NSID, AUDIO_SPACE_TYPE, CLOSE_SCOPE, JAM_SERVICE_AUDIENCE } = config;
// settings authorize with their own method, so the consent screen says "update settings" (see the coordinator's /v1/preferences)
const SETTINGS_METHOD = `${NSID.track.replace(/\.track$/, '')}.settings.update`;
const SCOPE = ['atproto', `repo:${NSID.track}`, `repo:${NSID.policy}`, CLOSE_SCOPE, `rpc:${SETTINGS_METHOD}?aud=${JAM_SERVICE_AUDIENCE}`].join(' ');
const API = (process.env.PLYR_API || 'https://api.plyr.fm').replace(/\/$/, '');
const HOME = process.env.PLYR_ARTIST_HOME || join(homedir(), '.config', 'plyr-artist');
const DEFAULT_PORT = 53682;
const api = createApi(API, () => 'plyr-artist');

const HELP = `plyr-artist ${VERSION}: set up your plyr.fm artist account from your own agent.

  login <handle>             sign in through your PDS (prints a link to open, then waits)
  whoami                     who is signed in, and what this helper may do
  status                     your support link, stores, and every track with who can listen
  products [--store bazaar --shop <handle> --storefront <store web address>]
                             what your connected stores sell, or what a shop sells before you connect it
  connect-store <store> <shop handle> [--storefront <store web address>]
                             bazaar needs --storefront: the web address of the seller's own bazaar
  disconnect-store <store>
  support-link <url | --remove>
  buy-link <track> <url | --remove>
  who-can-listen <track> [<track>...] everyone
  who-can-listen <track> [<track>...] people [--bought-track] [--bought <release or track>]... [--supporters] [--signed-in] [--people <handle,handle>]
                             prints what would change for each track. add --confirm to do it.
                             --bought-track: people who bought that track, alone or inside any release
                             it comes in (one rule; each track gets its own).
  logout

<track> is a track's id or its exact title (see \`status\`). <release or track> is the exact title or address of something your store sells (see \`products\`).`;

// ---------- session ----------

type Saved = { port: number; clientId: string };

function file(name: string) { return join(HOME, name); }
function readJson<T>(name: string, fallback: T): T {
  try { return JSON.parse(readFileSync(file(name), 'utf8')) as T; } catch { return fallback; }
}
function writeJson(name: string, value: unknown) {
  mkdirSync(HOME, { recursive: true, mode: 0o700 });
  writeFileSync(file(name), JSON.stringify(value, null, 2), { mode: 0o600 });
}

function store<T>(name: string) {
  return {
    async get(key: string): Promise<T | undefined> { return readJson<Record<string, T>>(name, {})[key]; },
    async set(key: string, value: T) { writeJson(name, { ...readJson<Record<string, T>>(name, {}), [key]: value }); },
    async del(key: string) { const all = readJson<Record<string, T>>(name, {}); delete all[key]; writeJson(name, all); },
  };
}

function client(port: number) {
  const clientMetadata = buildAtprotoLoopbackClientMetadata({ scope: SCOPE as never, redirect_uris: [`http://127.0.0.1:${port}/callback`] });
  let chain = Promise.resolve();
  return new NodeOAuthClient({
    clientMetadata,
    stateStore: store<NodeSavedState>('states.json'),
    sessionStore: store<NodeSavedSession>('sessions.json'),
    // one process at a time; a simple in-process queue is enough
    requestLock: async (_name, fn) => { const run = chain.then(fn); chain = run.then(() => {}, () => {}); return run; },
  });
}

// login returns as soon as the link is printed: a detached listener waits for the
// artist's approval, so an agent whose commands time out quickly still signs in
async function login(handle: string | undefined) {
  if (!handle) throw new UsageError('say which account: `login <handle>`.');
  const port = Number(parseArgs(process.argv.slice(3)).flags.port?.[0] ?? DEFAULT_PORT);
  const pending = readJson<{ pid?: number }>('login.json', {});
  if (pending.pid) { try { process.kill(pending.pid); } catch {} }
  if (existsSync(file('account.json'))) rmSync(file('account.json'));
  const url = await client(port).authorize(handle.replace(/^@/, ''), { scope: SCOPE });
  const child = spawn(process.execPath, [process.argv[1], '__listen', String(port)], { detached: true, stdio: 'ignore', env: process.env });
  child.unref();
  writeJson('login.json', { pid: child.pid, handle: handle.replace(/^@/, ''), state: 'waiting', at: new Date().toISOString() });
  console.log('send the artist this link. they open it, sign in to their PDS, and approve:\n');
  console.log(url.toString());
  console.log('\nthe approval page lists exactly what this helper may do. after they approve, the page says "signed in".');
  console.log('then run `whoami` to check. this link works for 10 minutes.');
}

/** the detached half of login: takes the PDS's redirect back, once */
async function listen(port: number) {
  const oauth = client(port);
  const finish = (state: Record<string, unknown>) => { writeJson('login.json', { ...readJson('login.json', {}), ...state, pid: undefined }); process.exit(0); };
  const server = createServer(async (request, response) => {
    const params = new URL(request.url ?? '/', `http://127.0.0.1:${port}`).searchParams;
    if (!params.has('code') && !params.has('error')) { response.writeHead(404).end(); return; }
    try {
      const { session } = await oauth.callback(params);
      writeJson('account.json', { did: session.did, port });
      response.writeHead(200, { 'content-type': 'text/plain; charset=utf-8' }).end('signed in. you can close this tab and go back to your agent.');
      finish({ state: 'done' });
    } catch (error) {
      response.writeHead(400, { 'content-type': 'text/plain; charset=utf-8' }).end('sign-in didn’t finish. go back to your agent; it can send a new link.');
      finish({ state: 'failed', error: error instanceof Error ? error.message : String(error) });
    }
  });
  server.on('error', error => finish({ state: 'failed', error: `could not wait for the approval on port ${port}: ${error.message}. run login again with --port <another number>.` }));
  server.listen(port, '127.0.0.1');
  setTimeout(() => finish({ state: 'expired' }), 600_000);
}

function printGrants(scope: string, did: string) {
  const granted = new Set(scope.split(' '));
  const missing = SCOPE.split(' ').filter(part => !granted.has(part) && !(part.startsWith('space:') && config.hasCloseGrant(scope, did)));
  console.log('this helper may: change your tracks and who can listen to them, and your plyr.fm selling settings. nothing else.');
  if (missing.length) console.log(`your PDS left out: ${missing.join(', ')}. some commands will fail; run login again and approve everything.`);
}

async function signedIn(): Promise<{ did: string; session: OAuthSession }> {
  const account = readJson<{ did?: string; port?: number }>('account.json', {});
  if (!account.did) {
    const pending = readJson<{ state?: string; error?: string }>('login.json', {});
    if (pending.state === 'waiting') throw new UsageError('still waiting for the artist to approve the sign-in link. run this again once they have.');
    if (pending.state === 'failed') throw new UsageError(`the sign-in didn’t finish: ${pending.error ?? 'unknown error'}. run login again for a new link.`);
    if (pending.state === 'expired') throw new UsageError('the sign-in link expired before it was approved. run login again for a new link.');
    throw new UsageError('not signed in. run `login <handle>` first.');
  }
  const session = await client(account.port ?? DEFAULT_PORT).restore(account.did).catch(() => {
    throw new UsageError('your sign-in ran out or was revoked. run `login <handle>` again.');
  });
  return { did: account.did, session };
}

// a session from before plyr's services moved to api.plyr.fm signs service tokens under the old names
const agentFor = (session: OAuthSession) => ({
  handle: async (path: string, init?: RequestInit) => {
    const base = { handle: (target: string, options?: RequestInit) => session.fetchHandler(target, options) };
    return signsUnderHeldNames(base, (await session.getTokenInfo()).scope, config.AUDIENCE_ALIASES).handle(path, init);
  }
});

function settings(session: OAuthSession) {
  const transport = preferenceTransport(agentFor(session), { ...config, JAM_JOIN_METHOD: SETTINGS_METHOD }, AbortSignal.timeout(30_000));
  return {
    read: () => transport(),
    save: (patch: Record<string, unknown>) => transport(patch),
  };
}

// ---------- reads ----------

async function allTracks(did: string): Promise<Track[]> {
  const tracks: Track[] = [];
  let cursor: string | undefined;
  for (let page = 0; page < 20; page++) {
    const next = await api.tracks({ artist_did: did, limit: 100, cursor });
    tracks.push(...next.data);
    if (!next.has_more || !next.next_cursor) break;
    cursor = next.next_cursor;
  }
  return tracks;
}

async function policiesFor(track: Track): Promise<Policy[]> {
  const space = trackSpace(track, AUDIO_SPACE_TYPE);
  return space ? listPolicies({ policyCollection: NSID.policy, audioSpaceType: AUDIO_SPACE_TYPE }, track.artist.did, space) : [];
}

async function myProducts(did: string, session: OAuthSession): Promise<{ products: StoreProduct[]; open: string[]; stores: { provider: string; shop: string }[] }> {
  const artist = await artistRead(did);
  if (!artist) throw new UsageError(NO_PROFILE);
  const open = openProviders(artist.store_providers).map(provider => provider.id);
  const { stores } = readSelling(await settings(session).read());
  return { products: open.length ? await storeProducts(stores, artist.store_providers, publicRecords()) : [], open, stores };
}

const price = (amount: number, currency: string) => formatPrice(amount, currency);

const NO_PROFILE = 'plyr.fm has no artist profile for this account yet, so stores can’t be connected. open plyr.fm, go to your profile, and save it once (even unchanged); then try again.';

/** the artist read, or undefined while the account has no plyr.fm profile */
async function artistRead(did: string) {
  return api.artist(did).catch(error => { if (error instanceof ApiError && error.status === 404) return undefined; throw error; });
}

/** the storefront DID a store's receipts are signed by, for stores that ask for one, once a store answers there */
async function storefrontDid(provider: ReceiptProvider, flags: Record<string, string[]>): Promise<string | undefined> {
  if (!provider.storefront) return undefined;
  const text = flags.storefront?.[0];
  if (!text) throw new UsageError(`${provider.name} needs --storefront: ${provider.storefront.ask}, e.g. ${provider.storefront.placeholder}.`);
  return findStorefront(provider, text, (id, did) => api.checkStorefront(id, did)).catch(error => { throw new UsageError(error instanceof Error ? error.message : String(error)); });
}

async function shopDid(text: string): Promise<string> {
  const value = text.trim().replace(/^@/, '');
  if (/^did:[a-z]+:[a-zA-Z0-9._:%-]+$/.test(value)) return value;
  const did = await resolveHandle(value).catch(() => null);
  if (typeof did !== 'string') throw new UsageError(`could not find the shop "${value}".`);
  return did;
}

// ---------- commands ----------

async function whoami() {
  const { did, session } = await signedIn();
  const info = await session.getTokenInfo();
  const artist = await artistRead(did);
  console.log(`signed in as ${artist?.handle ?? did} (${did}).`);
  printGrants(info.scope, did);
}

async function status() {
  const { did, session } = await signedIn();
  const [artist, prefs, tracks] = await Promise.all([artistRead(did), settings(session).read(), allTracks(did)]);
  const selling = readSelling(prefs);
  const open = openProviders(artist?.store_providers);
  const products = open.length ? await storeProducts(selling.stores, artist?.store_providers, publicRecords()) : [];
  console.log(artist ? `${artist.display_name || artist.handle} (@${artist.handle})` : `${tracks[0]?.artist.profile.handle ?? did}`);
  console.log(`support link: ${selling.supportUrl ? `${selling.supportUrl} (shows as "support on ${storeName(selling.supportUrl)}")` : 'none'}`);
  if (!artist) console.log(`stores: ${NO_PROFILE}`);
  else if (!open.length) console.log('stores: plyr.fm doesn’t count store purchases for your account yet, so `connect-store` won’t work. everything else does.');
  else console.log(`stores: ${selling.stores.length ? (await Promise.all(selling.stores.map(async item => `${item.provider} (shop ${await shopHandle(item.shop)})`))).join(', ') : 'none connected'}. stores plyr.fm can check for you: ${open.map(item => item.id).join(', ')}.`);
  console.log(`\n${tracks.length} tracks:`);
  for (const track of tracks) {
    const audience = trackAudience(track);
    const rules = audience === 'supporters' ? (await policiesFor(track)).map(policy => ruleLine(policy.rule, products, price)) : [];
    const link = selling.buyLinks.find(item => item.subject === track.record.uri);
    const who = audience === 'everyone' ? 'everyone' : audience === 'only-you' ? 'only you' : `people you choose: ${rules.join('; ') || 'nobody yet'}`;
    console.log(`- "${track.metadata.title}" id ${track.record.rkey}: ${who}${link ? ` · buy link ${link.url}` : ''}`);
  }
}

async function products(flags: Record<string, string[]>) {
  // a shop's catalog is public: looking before connecting needs no sign-in
  if (flags.shop) {
    const provider = receiptProvider(flags.store?.[0] ?? '');
    if (!provider) throw new UsageError('say which store with --store (plyr.fm knows: bazaar).');
    const list = await provider.products(await shopDid(flags.shop[0]), publicRecords(), await storefrontDid(provider, flags));
    printProducts(list);
    return;
  }
  const { did, session } = await signedIn();
  const mine = await myProducts(did, session);
  if (!mine.open.length) throw new UsageError('plyr.fm doesn’t count store purchases for your account yet.');
  if (!mine.stores.length) throw new UsageError('no store connected. connect one with `connect-store <store> <shop handle>`.');
  printProducts(mine.products);
}

function printProducts(list: StoreProduct[]) {
  if (!list.length) { console.log('this shop sells nothing yet.'); return; }
  const line = (item: StoreProduct) => `- "${item.title}" · ${productLine(item, price)}${productDetail(item) ? ` · ${productDetail(item)}` : ''} · ${item.good}`;
  const bundles = list.filter(item => item.kind === 'bundle');
  const singles = list.filter(item => item.kind === 'single');
  if (bundles.length) console.log(`releases (buying one gets every track in it):\n${bundles.map(line).join('\n')}`);
  if (singles.length) console.log(`${bundles.length ? '\n' : ''}tracks (people who bought one alone or inside a release both count):\n${singles.map(line).join('\n')}`);
}

/** read the settings back after a write, so "saved" is what plyr.fm says, not what was sent */
async function savedSelling(session: OAuthSession, holds: (selling: ReturnType<typeof readSelling>) => boolean) {
  const selling = readSelling(await settings(session).read());
  if (!holds(selling)) throw new Error('plyr.fm didn’t keep that change. run `status` to see what it has, then try again.');
  return selling;
}

async function connectStore(providerId: string | undefined, shopText: string | undefined, flags: Record<string, string[]>) {
  if (!providerId || !shopText) throw new UsageError('`connect-store <store> <shop handle>`, e.g. `connect-store bazaar yourshop.example`.');
  const { did, session } = await signedIn();
  const artist = await artistRead(did);
  if (!artist) throw new UsageError(NO_PROFILE);
  const provider = openProviders(artist.store_providers).find(item => item.id === providerId);
  if (!provider) throw new UsageError(receiptProvider(providerId) ? 'plyr.fm doesn’t count purchases from that store for your account yet.' : `plyr.fm doesn’t know a store called "${providerId}".`);
  const storefront = await storefrontDid(provider, flags);
  const shop = await shopDid(shopText);
  const list = await provider.products(shop, publicRecords(), storefront);
  if (!list.length) throw new UsageError(`${shopText} has nothing for sale on ${provider.name}. check the shop handle.`);
  const store = settings(session);
  const { stores } = readSelling(await store.read());
  await store.save({ stores: withStore(stores, { provider: provider.id, shop, ...(storefront ? { storefront } : {}) }) });
  await savedSelling(session, saved => saved.stores.some(item => item.provider === provider.id && item.shop === shop && item.storefront === storefront));
  console.log(`connected ${provider.name} (${shopText}). plyr.fm now has it saved. it sells:`);
  printProducts(list);
}

async function disconnectStore(providerId: string | undefined) {
  if (!providerId) throw new UsageError('`disconnect-store <store>`.');
  const { session } = await signedIn();
  const store = settings(session);
  const { stores } = readSelling(await store.read());
  await store.save({ stores: withoutStore(stores, providerId) });
  await savedSelling(session, saved => !saved.stores.some(item => item.provider === providerId));
  console.log(`disconnected ${providerId}. tracks that let in people who bought there keep that rule; change them with who-can-listen.`);
}

async function supportLink(text: string | undefined, remove: boolean) {
  const { session } = await signedIn();
  const url = remove ? '' : normalizeLink(text ?? '');
  if (!remove && !url) throw new UsageError('give an https link, or --remove.');
  await settings(session).save({ supportUrl: url });
  await savedSelling(session, saved => (saved.supportUrl ?? '') === url);
  console.log(url ? `support link saved. listeners see "support on ${storeName(url)}".` : 'support link removed.');
}

async function buyLink(trackText: string | undefined, text: string | undefined, remove: boolean) {
  if (!trackText) throw new UsageError('`buy-link <track> <url>` or `buy-link <track> --remove`.');
  const { did, session } = await signedIn();
  const track = findTrack(await allTracks(did), trackText);
  const url = remove ? undefined : normalizeLink(text ?? '');
  if (!remove && !url) throw new UsageError('give an https link, or --remove.');
  const store = settings(session);
  const { buyLinks } = readSelling(await store.read());
  await store.save({ buyLinks: withBuyLink(buyLinks, url ? { subject: track.record.uri, url } : { subject: track.record.uri }) });
  await savedSelling(session, saved => saved.buyLinks.find(item => item.subject === track.record.uri)?.url === url);
  console.log(url ? `"${track.metadata.title}": listeners see "buy on ${storeName(url)}". a plain link doesn’t unlock the track here; use who-can-listen --bought for that.` : `removed the buy link for "${track.metadata.title}".`);
}

const AUDIENCE_WORDS = new Set(['everyone', 'people', 'only-you']);

async function whoCanListen(positional: string[], flags: Record<string, string[]>) {
  const split = positional.findIndex(word => AUDIENCE_WORDS.has(word));
  const trackTexts = split < 0 ? positional : positional.slice(0, split);
  const rest = split < 0 ? [] : positional.slice(split);
  if (!trackTexts.length) throw new UsageError('`who-can-listen <track> [<track>...] everyone` or `who-can-listen <track> [<track>...] people --bought-track`.');
  const { did, session } = await signedIn();
  const all = await allTracks(did);
  const tracks = trackTexts.map(text => findTrack(all, text));
  const needsProducts = !!flags.bought || !!flags['bought-track'];
  // products name the store rules in the dry run, so they're read even when not choosing one
  const mine = needsProducts ? await myProducts(did, session) : await myProducts(did, session).catch(() => ({ products: [] as StoreProduct[], open: [] as string[], stores: [] }));
  if (needsProducts && !mine.open.length) throw new UsageError('plyr.fm doesn’t count store purchases for your account yet, so --bought can’t be used.');
  const members = flags.people ? await Promise.all(flags.people.flatMap(value => value.split(',')).filter(Boolean).map(memberDid)) : [];
  const plans = [];
  for (const track of tracks) {
    const target = readTarget(rest, flags, mine.products, members, track.metadata.title);
    const change = describeChange(track, await policiesFor(track), target, mine.products);
    plans.push({ track, target, change });
  }
  console.log(plans.map(plan => plan.change.lines.join('\n')).join('\n\n'));
  const todo = plans.filter(plan => plan.change.changes);
  if (!todo.length) return;
  if (!flags.confirm) {
    console.log(`\nnothing has changed yet.${todo.length > 1 ? ` one yes covers all ${todo.length} tracks above.` : ''}`);
    console.error('(for the agent: show the lines above to the artist; if they say yes, run the same command with --confirm.)');
    return;
  }
  const moves = agentTrackMoves(config, agentFor(session), did);
  for (const { track, target } of todo) {
    const cid = await moves.move(track.record.rkey, trackAudience(track), target.audience, target.rules);
    if (cid) await api.awaitRecord(track.record.uri, cid, 10_000).catch(() => undefined);
  }
  // read back what plyr.fm and the PDS now say, not what was asked for
  const after = await allTracks(did);
  console.log('\ndone. plyr.fm now says:');
  for (const { track } of todo) {
    const now = after.find(item => item.record.uri === track.record.uri);
    if (!now) { console.log(`- "${track.metadata.title}": not showing yet. run \`status\` in a minute.`); continue; }
    const audience = trackAudience(now);
    const rules = audience === 'supporters' ? (await policiesFor(now)).map(policy => ruleLine(policy.rule, mine.products, price)) : [];
    console.log(`- "${now.metadata.title}": ${audience === 'everyone' ? 'everyone' : audience === 'only-you' ? 'only you' : `people you choose: ${rules.join('; ') || 'nobody yet'}`}`);
  }
}

async function logout() {
  const account = readJson<{ did?: string; port?: number }>('account.json', {});
  if (account.did) await client(account.port ?? DEFAULT_PORT).revoke(account.did).catch(() => {});
  for (const name of ['account.json', 'sessions.json', 'states.json', 'login.json']) if (existsSync(file(name))) rmSync(file(name));
  console.log('signed out, and the sign-in is revoked on your PDS.');
}

async function main() {
  const [command, ...args] = process.argv.slice(2);
  const { positional, flags } = parseArgs(args);
  switch (command) {
    case 'login': return login(positional[0]);
    case '__listen': return listen(Number(positional[0]));
    case 'whoami': return whoami();
    case 'status': return status();
    case 'products': return products(flags);
    case 'connect-store': return connectStore(positional[0], positional[1], flags);
    case 'disconnect-store': return disconnectStore(positional[0]);
    case 'support-link': return supportLink(positional[0], !!flags.remove);
    case 'buy-link': return buyLink(positional[0], positional[1], !!flags.remove);
    case 'who-can-listen': return whoCanListen(positional, flags);
    case 'logout': return logout();
    case 'version': case '--version': console.log(VERSION); return;
    default: console.log(HELP);
  }
}

main().catch(error => {
  console.error(error instanceof UsageError ? error.message : `failed: ${error instanceof Error ? error.message : String(error)}`);
  process.exit(1);
});
