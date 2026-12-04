import type { Did } from '../auth-state.ts';
import { listRecords, repoOk, type RepoRpc } from './repo-rpc.ts';

/** A track gated on the old plyr.fm: its audio stayed there, so plyr.fm shows it to no one; only its artist's you page lists it. */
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
  const one = count === 1;
  return {
    title: one ? '1 track didn’t come over' : `${count} tracks didn’t come over`,
    detail: `${one ? 'it was' : 'they were'} for supporters or signed-in listeners on the old plyr.fm, and ${one ? 'its' : 'their'} audio stayed there, so nobody can see or play ${one ? 'it' : 'them'} here, you included. upload the file again to choose who can listen.`
  };
}
