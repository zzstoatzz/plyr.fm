import { PlainError } from '../plain-error.ts';
import type { Agent, Did } from '../auth-state.ts';
import type { Audience } from '../access/audience.ts';
import type { Rule } from '../access/policy.ts';
import { choiceRules } from '../access/track-choice.ts';
import { AUDIO_CONTAINERS, containerFromContentType } from '../audio-format.ts';
import { listRecords, repoOk, type RepoRpc } from './repo-rpc.ts';
import { MAX_AUDIO_BYTES } from './track-audio.ts';

/**
 * A track gated on the old plyr.fm. Its audio stayed in plyr.fm's storage, so nobody can play it until it moves into a
 * space on its artist's PDS. Only the artist's own session can write there, so their app does it the next time they're
 * signed in, quietly, to wherever the old gate said: signed in or supporters → people you choose, owner → only you.
 */
export interface LegacyGated {
  uri: string;
  rkey: string;
  title: string;
  audience: Audience;
  rules: Rule[];
}

export function isLegacyGated(value: Record<string, unknown>): boolean {
  return Object.hasOwn(value, 'supportGate') && !Object.hasOwn(value, 'audioSpace');
}

/** who could listen before, said the way next says it */
export async function legacyAudience(gate: unknown): Promise<{ audience: Audience; rules: Rule[] }> {
  const type = gate && typeof gate === 'object' && 'type' in gate ? gate.type : undefined;
  if (type === 'owner') return { audience: 'only-you', rules: [] };
  const ways = type === 'signed_in' ? [{ kind: 'signedIn' as const }] : [{ kind: 'supporter' as const }];
  return { audience: 'supporters', rules: await choiceRules({ closed: true, ways }) };
}

/** remembers on a device that an account has none left, so its whole track list isn't read on every open */
export const legacyGatedKey = (did: string) => `plyr.legacy-gated.none.${did}`;

export async function findLegacyGated(rpc: RepoRpc, did: Did, collection: `${string}.${string}.${string}`): Promise<LegacyGated[]> {
  const found: LegacyGated[] = [];
  let cursor: string | undefined;
  for (let page = 0; page < 100; page++) {
    const result = await repoOk(listRecords(rpc, { params: { repo: did, collection, limit: 100, cursor } }));
    for (const record of result.records) {
      if (!isLegacyGated(record.value)) continue;
      found.push({
        uri: record.uri,
        rkey: record.uri.split('/').pop()!,
        title: typeof record.value.title === 'string' && record.value.title.trim() ? record.value.title : 'untitled',
        ...await legacyAudience(record.value.supportGate)
      });
    }
    cursor = result.cursor;
    if (!cursor || !result.records.length) break;
  }
  return found;
}

type ReadConfig = { UPLOAD_COORDINATOR_URL: string; UPLOAD_SERVICE_AUDIENCE: string; UPLOAD_AUTHORIZE_METHOD: string };
export type LegacyAudio = { bytes: ArrayBuffer; type: string; fileType: string };

/** the old audio of one of the signed-in artist's own tracks, from plyr.fm; undefined when plyr.fm has none for it */
export async function readLegacyAudio(config: ReadConfig, agent: Agent, uri: string, fetcher: typeof fetch = fetch): Promise<LegacyAudio | undefined> {
  const issued = await agent.handle(`/xrpc/com.atproto.server.getServiceAuth?${new URLSearchParams({ aud: config.UPLOAD_SERVICE_AUDIENCE, lxm: config.UPLOAD_AUTHORIZE_METHOD })}`);
  const token: unknown = issued.ok ? await issued.json() : undefined;
  if (!token || typeof token !== 'object' || !('token' in token) || typeof token.token !== 'string') throw new PlainError('could not verify your account.');
  const admitted = await fetcher(`${config.UPLOAD_COORDINATOR_URL}/v1/legacy-gated/authorize`, { method: 'POST', redirect: 'error', cache: 'no-store',
    headers: { 'content-type': 'application/json' }, body: JSON.stringify({ serviceToken: token.token, recordUri: uri }) });
  if (!admitted.ok) throw new PlainError('could not reach plyr.fm.');
  const grant: unknown = await admitted.json();
  if (!grant || typeof grant !== 'object' || !('url' in grant) || !('capability' in grant) || typeof grant.url !== 'string' || typeof grant.capability !== 'string') throw new PlainError('could not reach plyr.fm.');
  const url = new URL(grant.url);
  if (url.protocol !== 'https:' || url.search || url.hash || !url.pathname.endsWith('/' + uri.split('/').pop())) throw new PlainError('could not reach plyr.fm.');
  const response = await fetcher(url.href, { redirect: 'error', cache: 'no-store', headers: { authorization: `Bearer ${grant.capability}` } });
  if (response.status === 404) return undefined;
  if (!response.ok) throw new PlainError('could not read the old audio.');
  const container = containerFromContentType(response.headers.get('content-type'));
  if (!container) throw new PlainError('the old audio is in a format plyr.fm can’t place.');
  const bytes = await response.arrayBuffer();
  if (bytes.byteLength > MAX_AUDIO_BYTES) return undefined;
  const { contentType, fileType } = AUDIO_CONTAINERS[container];
  return { bytes, type: contentType, fileType };
}

type Moves = { bringOver(rkey: string, audio: LegacyAudio, to: Audience, rules: Rule[]): Promise<string | undefined> };

/** moves every old gated track it can; one that fails stays where it was for the next sign-in. resolves to how many moved */
export async function bringOverLegacyGated(tracks: LegacyGated[], read: (track: LegacyGated) => Promise<LegacyAudio | undefined>, moves: Moves,
  report: (track: LegacyGated, error: unknown) => void = () => {}): Promise<number> {
  let moved = 0;
  for (const track of tracks) {
    try {
      const audio = await read(track);
      if (!audio) continue;
      await moves.bringOver(track.rkey, audio, track.audience, track.rules);
      moved++;
    } catch (error) { report(track, error); }
  }
  return moved;
}
