import { ClientResponseError, ok } from '@atcute/client';
import { TID } from '@atproto/common-web';
import { fromSpaceWireDeep, spaceXrpcBody, spaceXrpcPath } from '@plyr/next-core/space-address';
import type { Auth } from '../auth-state';
import { getAuth } from '../auth-state';
import { NSID } from '../auth-config';
import { closedRecords, managedPolicy, reopenedRecord, requireManagedSpace, spaceFor } from './close';
import { spaceParts } from './policy';
import { sameRule } from '@plyr/next-core/access/policy';
import type { UploadAccess } from '@plyr/next-core/pds';
import { addPolicy, listPolicies } from './policy-pds';
import { PlainError } from '@plyr/next-core/plain-error';

type Nsid = `${string}.${string}.${string}`;
type Value = Record<string, unknown>;
class SpaceRequestError extends PlainError {
  readonly code: string;
  constructor(code: string) { super('could not change who can listen. try again.'); this.code = code; }
}
const object = (value: unknown): value is Value => !!value && typeof value === 'object' && !Array.isArray(value);

/** close public tracks into one space, or open closed ones again, on the signed-in artist's PDS */
export function trackAccess(auth: Auth) {
  function session() {
    const { did, agent, rpc } = auth;
    if (!did || !agent || !rpc) throw new PlainError('sign in to change who can listen.');
    if (getAuth().did !== did || getAuth().rpc !== rpc) throw new PlainError('account changed. return to the original account.');
    if (!auth.closing) throw new PlainError('sign in again to allow closing your tracks.');
    return { did, agent, rpc };
  }
  async function space(method: string, params?: Record<string, string>, body?: object) {
    const { agent } = session();
    const response = await agent.handle(spaceXrpcPath(method, params), {
      method: body ? 'POST' : 'GET', ...(body ? { headers: { 'content-type': 'application/json' }, body: JSON.stringify(spaceXrpcBody(body)) } : {}),
    });
    const value: unknown = fromSpaceWireDeep(await response.json().catch(() => ({})));
    session();
    if (!response.ok) throw new SpaceRequestError(object(value) && typeof value.error === 'string' ? value.error : 'Unavailable');
    return value;
  }
  async function ensureSpace(uri: string) {
    const skey = spaceParts(uri)!.skey;
    try { await space('com.atproto.space.createSpace', undefined, { spaceType: spaceParts(uri)!.type, skey, policy: managedPolicy() }); }
    catch (error) { if (!(error instanceof SpaceRequestError) || error.code !== 'SpaceAlreadyExists') throw error; }
    requireManagedSpace(await space('com.atproto.space.getSpace', { space: uri }), uri);
  }
  async function readPublic(rkey: string) {
    const { did, rpc } = session();
    const result = await ok(rpc.get('com.atproto.repo.getRecord', { params: { repo: did, collection: NSID.track as Nsid, rkey } }));
    if (!result.cid || !object(result.value)) throw new PlainError('could not read your track.');
    return { cid: result.cid, value: result.value };
  }
  async function writePublic(rkey: string, record: Value, swap: string) {
    const { did, rpc } = session();
    await ok(rpc.post('com.atproto.repo.putRecord', { input: { repo: did, collection: NSID.track as Nsid, rkey, record, swapRecord: swap } }))
      .catch((error: unknown) => {
        if (error instanceof ClientResponseError && error.error === 'InvalidSwap') throw new PlainError('this track changed elsewhere. reload and try again.');
        throw error;
      });
  }
  function ownRkey(uri: string, did: string) {
    const prefix = `at://${did}/${NSID.track}/`;
    if (!uri.startsWith(prefix)) throw new PlainError('you can only change your own tracks.');
    return uri.slice(prefix.length);
  }

  /** move each track's audio into `skey`'s space (a new one when omitted); returns the space */
  async function close(trackUris: string[], skey = TID.nextStr()): Promise<string> {
    const { did } = session();
    const target = spaceFor(did, skey);
    await ensureSpace(target);
    for (const uri of trackUris) {
      const rkey = ownRkey(uri, did);
      const current = await readPublic(rkey);
      const records = closedRecords(current.value, target, did, rkey);
      try {
        await space('com.atproto.space.createRecord', undefined, { space: target, repo: did, collection: NSID.track, rkey, record: records.protected });
      } catch (error) { if (!(error instanceof SpaceRequestError) || error.code !== 'RecordAlreadyExists') throw error; }
      await writePublic(rkey, records.public, current.cid);
    }
    return target;
  }

  /** give each closed track its audio back on the public record */
  async function reopen(trackUris: string[]): Promise<void> {
    const { did } = session();
    for (const uri of trackUris) {
      const rkey = ownRkey(uri, did);
      const current = await readPublic(rkey);
      const location = typeof current.value.audioSpace === 'string' ? current.value.audioSpace : '';
      const match = /^(at:\/\/[^/]+\/space\/[^/]+\/[^/]+)\/([^/]+)\/([^/]+)\/([^/]+)$/.exec(location);
      if (!match || match[2] !== did || match[3] !== NSID.track) throw new PlainError('this track is not closed in your own space.');
      const copy = await space('com.atproto.space.getRecord', { space: match[1], repo: did, collection: NSID.track, rkey: match[4] });
      if (!object(copy) || !object(copy.value)) throw new PlainError('could not find the audio for this track.');
      await writePublic(rkey, reopenedRecord(current.value, copy.value), current.cid);
      await space('com.atproto.space.deleteRecord', undefined, { space: match[1], repo: did, collection: NSID.track, rkey: match[4] }).catch(() => undefined);
    }
  }
  /** a new track's audio goes straight into its space (named by the track's rkey, or the one its album shares); the public record points at it */
  async function protect(record: Value, rkey: string, spaceKey = rkey): Promise<Value> {
    const { did } = session();
    const target = spaceFor(did, spaceKey);
    await ensureSpace(target);
    const records = closedRecords(record, target, did, rkey);
    try {
      await space('com.atproto.space.createRecord', undefined, { space: target, repo: did, collection: NSID.track, rkey, record: records.protected });
    } catch (error) { if (!(error instanceof SpaceRequestError) || error.code !== 'RecordAlreadyExists') throw error; }
    return records.public;
  }

  return { close, reopen, protect };
}

/** closing for the upload pipeline, or undefined when this session can't close music */
export function uploadAccess(account: Auth): UploadAccess | undefined {
  if (!account.closing || !account.policyEditing || !account.did) return undefined;
  const did = account.did;
  const { protect } = trackAccess(account);
  return {
    protect,
    async addWaysIn(trackUri, rules, spaceKey) {
      const target = spaceFor(did, spaceKey ?? trackUri.slice(`at://${did}/${NSID.track}/`.length));
      const existing = await listPolicies(did, target);
      for (const rule of rules) if (!existing.some(policy => sameRule(policy.rule, rule))) await addPolicy(account, target, rule);
    },
  };
}
