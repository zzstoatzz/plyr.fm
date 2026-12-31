import type { AuthConfig } from './auth-config.ts';
import type { Auth } from './auth-state.ts';
import { fromSpaceWire, spaceXrpcBody, spaceXrpcPath } from './space-address.ts';

/** The jam an account hosts now, as the jams service has it: its key, `null` when there's none, `undefined` when the service can't say. */
export type HostedJam = string | null | undefined;
type Account = Pick<Auth<unknown>, 'did' | 'agent' | 'jamEnding'>;

/** A space this young may belong to a jam that is still starting: it's made before the service hears of the jam. */
export const STARTING_MS = 60 * 60_000;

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
export function createJamCleanup({ JAM_SPACE }: Pick<AuthConfig, 'JAM_SPACE'>) {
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

  /** `ended` is a jam this app saw end, so it can't be one that's still starting. Answers with how many went. */
  async function sweep(account: Account, hosted: () => Promise<HostedJam>, { ended, now = Date.now, still = () => true }: { ended?: string; now?: () => number; still?: () => boolean } = {}) {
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

  return { sweep };
}
