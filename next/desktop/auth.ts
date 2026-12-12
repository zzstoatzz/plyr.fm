import { createInterface } from 'node:readline';
import { NodeOAuthClient, requestLocalLock, type NodeSavedSession, type NodeSavedState } from '@atproto/oauth-client-node';
import { createAuthConfig } from '@plyr/next-core/auth-config';
import { oauthMetadata } from '@plyr/next-core/oauth-metadata';

const config = createAuthConfig();
const metadata = oauthMetadata(config, 'native');
const key = {service: 'fm.plyr.desktop.preview', name: 'active-session'};
type Saved = {did: string; session: NodeSavedSession};

export function identifier(value: string): string {
    const id = value.trim().replace(/^at:\/\//i, '').replace(/^@/, '');
    if (/^did:(plc|web):[a-zA-Z0-9.:%_-]+$/.test(id)) return id;
    if (!/^(?:[a-z0-9][a-z0-9-]*\.)+[a-z][a-z0-9-]*$/i.test(id)) throw new Error('handle');
    return id.toLowerCase();
}

export function callbackParams(raw: string): URLSearchParams {
    const url = new URL(raw);
    if (url.href.split('?')[0] !== config.NATIVE_REDIRECT_URI || url.hash || !url.searchParams.get('state')) {
        throw new Error('callback');
    }
    return url.searchParams;
}

export function clientFor(saved?: Saved, persist = true) {
    const states = new Map<string, NodeSavedState>();
    return new NodeOAuthClient({
        clientMetadata: metadata as ConstructorParameters<typeof NodeOAuthClient>[0]['clientMetadata'],
        requestLock: requestLocalLock,
        handleResolver: 'https://bsky.social',
        stateStore: {
            async get(id) { return states.get(id); },
            async set(id, value) { states.set(id, value); },
            async del(id) { states.delete(id); }
        },
        sessionStore: {
            async get(did) { return saved?.did === did ? saved.session : undefined; },
            async set(did, session) {
                if (persist) await Bun.secrets.set({...key, value: JSON.stringify({did, session})});
                saved = { did, session };
            },
            async del(did) {
                if (saved?.did === did) {
                    if (persist) await Bun.secrets.delete(key);
                    saved = undefined;
                }
            }
        }
    });
}

export async function logout(clear: () => Promise<unknown>, revoke: () => Promise<unknown>): Promise<void> {
    await clear();
    await Promise.race([revoke().catch(() => undefined), Bun.sleep(5000)]);
}

async function run(): Promise<void> {
    const input = createInterface({ input: process.stdin });
    const lines = input[Symbol.asyncIterator]();
    const { op, handle } = JSON.parse((await lines.next()).value);
    if (op === 'login') {
        const client = clientFor();
        const target = await client.authorize(identifier(handle), { scope: 'atproto', signal: AbortSignal.timeout(15000) });
        if (target.protocol !== 'https:') throw new Error('server');
        console.log(JSON.stringify({url:target.href, scheme:new URL(config.NATIVE_REDIRECT_URI).protocol.slice(0,-1)}));
        const raw = (await lines.next()).value;
        if (!raw) return;
        const {session} = await client.callback(callbackParams(raw));
        console.log(JSON.stringify({did:session.did}));
        return;
    }
    const data = await Bun.secrets.get(key);
    if (!data) { console.log('{}'); return; }
    const saved: Saved = JSON.parse(data);
    if (op === 'logout') {
        await logout(() => Bun.secrets.delete(key), () => clientFor(saved, false).revoke(saved.did));
        console.log('{}');
    } else if (op === 'restore') {
        const session = await clientFor(saved).restore(saved.did);
        console.log(JSON.stringify({did:session.did}));
    }
}

if (import.meta.main) {
    run().then(() => process.exit(0), () => { console.log('{"error":true}'); process.exit(1); });
}
