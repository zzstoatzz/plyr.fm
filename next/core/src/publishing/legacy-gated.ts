import type { Did } from '../auth-state.ts';
import { listRecords, repoOk, type RepoRpc } from './repo-rpc.ts';

/** A track gated on the old plyr.fm: its audio stayed there, so plyr.fm shows it to no one but its artist. */
export interface LegacyGated {
  uri: string;
  title: string;
}

export function isLegacyGated(value: Record<string, unknown>): boolean {
  return Object.hasOwn(value, 'supportGate') && !Object.hasOwn(value, 'audioSpace');
}

export async function findLegacyGated(rpc: RepoRpc, did: Did, collection: `${string}.${string}.${string}`): Promise<LegacyGated[]> {
  const found: LegacyGated[] = [];
  let cursor: string | undefined;
  for (let page = 0; page < 100; page++) {
    const result = await repoOk(listRecords(rpc, { params: { repo: did, collection, limit: 100, cursor } }));
    for (const record of result.records) {
      if (!isLegacyGated(record.value)) continue;
      found.push({ uri: record.uri, title: typeof record.value.title === 'string' && record.value.title.trim() ? record.value.title : 'untitled' });
    }
    cursor = result.cursor;
    if (!cursor || !result.records.length) break;
  }
  return found;
}

export function legacyGatedCopy(count: number) {
  const these = count === 1 ? 'this track' : `these ${count} tracks`;
  return {
    title: count === 1 ? 'only you can see 1 track' : `only you can see ${count} tracks`,
    detail: `${these} had a gate on the old plyr.fm, and ${count === 1 ? 'its' : 'their'} audio didn’t come with ${count === 1 ? 'it' : 'them'}. upload the file again to choose who can listen.`
  };
}
