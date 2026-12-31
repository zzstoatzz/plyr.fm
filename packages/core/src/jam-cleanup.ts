import type { AuthConfig } from './auth-config.ts';
import type { Auth } from './auth-state.ts';
import { postCoordinator } from './coordinator-post.ts';
import { fromSpaceWire, spaceXrpcBody, spaceXrpcPath } from './space-address.ts';

/** The jam an account hosts now, as the jams service has it: its key, `null` when there's none, `undefined` when the service can't say. */
export type HostedJam = string | null | undefined;
type Account = Pick<Auth<unknown>, 'did' | 'agent' | 'jamEnding'>;

/** A space this young may belong to a jam that is still starting: it's made before the service hears of the jam. */
export const STARTING_MS = 60 * 60_000;

/** The service hears of a host leaving over its own connection; this lets it get there first. */
const LEFT_MS = 5_000;

const TID = /^[2-7a-j][2-7a-z]{12}$/;
/** when a space last changed, from its revision */
function changedAt(rev: unknown) {
  if (typeof rev !== 'string' || !TID.test(rev)) return undefined;
  let value = 0n;
  for (const letter of rev) value = value * 32n + BigInt('234567abcdefghijklmnopqrstuvwxyz'.indexOf(letter));
  return Number((value >> 10n) / 1000n);
}

const object = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value);

/**
 * Deletes the spaces of jams an account hosted that are over. A space is made per jam and nothing else ends it, so
 * this runs when a hosted jam ends and whenever the app opens. The service alone says which jam is still on: when it
 * can't, nothing is deleted.
 */
export function createJamCleanup({ JAM_SPACE, JAM_COORDINATOR_URL, JAM_SERVICE_AUDIENCE, JAM_JOIN_METHOD }: Pick<AuthConfig, 'JAM_SPACE' | 'JAM_COORDINATOR_URL' | 'JAM_SERVICE_AUDIENCE' | 'JAM_JOIN_METHOD'>) {
  async function request(account: Account, path: string, body?: object) {
    const controller = new AbortController(), timer = setTimeout(() => controller.abort(), 20_000);
    try {
      const response = await account.agent!.handle(path, {
        method: body ? 'POST' : 'GET', signal: controller.signal,
        ...(body ? { headers: { 'content-type': 'application/json' }, body: JSON.stringify(spaceXrpcBody(body)) } : {})
      });
      if (!response.ok) throw new Error(`jam cleanup failed (${response.status})`);
      return await response.json() as unknown;
    } finally { clearTimeout(timer); }
  }

  async function spaces(account: Account) {
    const prefix = `at://${account.did}/space/${JAM_SPACE.type}/`;
    const found: { space: string; key: string; changed: number | undefined }[] = [];
    let cursor: string | undefined;
    do {
      const page = await request(account, spaceXrpcPath('com.atproto.space.listSpaces', { spaceDid: account.did!, spaceType: JAM_SPACE.type, limit: '100', ...(cursor ? { cursor } : {}) }));
      if (!object(page) || !Array.isArray(page.spaces)) throw new Error('jam cleanup could not read the spaces');
      for (const item of page.spaces) {
        const space = object(item) && typeof item.space === 'string' ? fromSpaceWire(item.space) : '';
        if (space.startsWith(prefix)) found.push({ space, key: space.slice(prefix.length), changed: changedAt(item.spaceRev) });
      }
      cursor = typeof page.cursor === 'string' && page.cursor !== cursor && page.spaces.length ? page.cursor : undefined;
    } while (cursor);
    return found;
  }

  /** Asks the jams service about the account itself. An answer it doesn't give, or one from an older server, counts as not knowing. */
  async function hostedJam(account: Pick<Account, 'agent'>, headers: Record<string, string> = {}): Promise<HostedJam> {
    const controller = new AbortController(), timer = setTimeout(() => controller.abort(), 15_000);
    try {
      const service = await account.agent!.handle(`/xrpc/com.atproto.server.getServiceAuth?${new URLSearchParams({ aud: JAM_SERVICE_AUDIENCE, lxm: JAM_JOIN_METHOD })}`, { signal: controller.signal });
      const token = service.ok ? await service.json() as { token?: unknown } : undefined;
      if (typeof token?.token !== 'string') return undefined;
      const response = await postCoordinator(`${JAM_COORDINATOR_URL}/v1/jams/hosting`, {
        headers: { 'content-type': 'application/json', ...headers }, signal: controller.signal, body: JSON.stringify({ serviceToken: token.token })
      });
      const answer = response.ok ? await response.json() as unknown : undefined;
      if (!object(answer)) return undefined;
      if (answer.state === 'none') return null;
      return answer.state === 'hosting' && typeof answer.key === 'string' && answer.key ? answer.key : undefined;
    } catch { return undefined; } finally { clearTimeout(timer); }
  }

  /** `ended` is a jam this app saw end, so it can't be one that's still starting. Answers with how many went. */
  async function sweep(account: Account, { ended, headers, still = () => true, now = Date.now, hosted = () => hostedJam(account, headers) }: {
    ended?: string; headers?: Record<string, string>; still?: () => boolean; now?: () => number; hosted?: () => Promise<HostedJam>;
  } = {}) {
    if (!account.did || !account.agent || !account.jamEnding) return 0;
    const old = (await spaces(account)).filter(({ key, changed }) => key === ended || changed !== undefined && now() - changed > STARTING_MS);
    if (!old.length || !still()) return 0;
    // asked after the list, so a jam started meanwhile isn't in it
    const current = await hosted();
    if (current === undefined) return 0;
    let gone = 0;
    for (const { space, key } of old) {
      if (key === current) continue;
      if (!still()) break;
      await request(account, spaceXrpcPath('com.atproto.space.deleteSpace'), { space });
      gone++;
    }
    return gone;
  }

  /** Runs `sweep` for whoever is signed in: when they do, and once a jam they hosted here is over. A sweep that fails is made up for by the next. */
  function watch(getAccount: () => Account, headers?: Record<string, string>, wait = LEFT_MS) {
    let agent: Account['agent'] = null, hosting: string | undefined, timer: ReturnType<typeof setTimeout> | undefined;
    function run(ended?: string) {
      const account = getAccount();
      void sweep(account, { ended, headers, still: () => getAccount().agent === account.agent }).catch(() => undefined);
    }
    return {
      /** the account may have changed */
      account() {
        const account = getAccount();
        if (account.agent === agent) return;
        agent = account.agent;
        hosting = undefined;
        clearTimeout(timer);
        run();
      },
      /** the jam this app is in, if any */
      jam(jam: { host: string; key: string } | undefined) {
        const key = jam && jam.host === getAccount().did ? jam.key : undefined, ended = hosting;
        if (key === ended) return;
        hosting = key;
        clearTimeout(timer);
        if (ended) timer = setTimeout(() => run(ended), wait);
      },
      stop() { clearTimeout(timer); }
    };
  }

  return { sweep, hostedJam, watch };
}
