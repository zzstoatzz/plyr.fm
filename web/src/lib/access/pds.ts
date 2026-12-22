import { repoOk as ok, createRecord, type RepoRpc } from '@plyr/next-core/publishing/repo-rpc';
import { policyRecord, type Rule } from '@plyr/next-core/access/policy';
import { fromSpaceWireDeep, spaceXrpcBody, spaceXrpcPath } from '@plyr/next-core/space-address';
import type { Auth } from '@plyr/next-core/auth-state';
import { createClosing } from '@plyr/next-core/access/close';
import { sameRule, spaceParts } from '@plyr/next-core/access/policy';
import { listPolicies } from '@plyr/next-core/access/policy-read';
import type { UploadAccess } from '@plyr/next-core/pds';
import { auth as authState } from '$lib/auth';
import { authConfig } from '$lib/auth-config';
import { PlainError } from '@plyr/next-core/plain-error';

const { NSID } = authConfig;
const { closedRecords, managedPolicy, requireManagedSpace, spaceFor } = createClosing(authConfig);

type Value = Record<string, unknown>;
class SpaceRequestError extends PlainError {
  readonly code: string;
  constructor(code: string) { super('could not change who can listen. try again.'); this.code = code; }
}
const object = (value: unknown): value is Value => !!value && typeof value === 'object' && !Array.isArray(value);

/** closing a new upload's audio into a space on the signed-in artist's PDS */
export function trackAccess(auth: Auth<RepoRpc>) {
  function session() {
    const { did, agent, rpc } = auth;
    if (!did || !agent || !rpc) throw new PlainError('sign in to change who can listen.');
    if (authState.getAuth().did !== did || authState.getAuth().rpc !== rpc) throw new PlainError('account changed. return to the original account.');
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

  return { protect };
}

/** closing for the upload pipeline, or undefined when this session can't close music */
export function uploadAccess(account: Auth<RepoRpc>): UploadAccess | undefined {
  if (!account.closing || !account.policyEditing) return undefined;
  const { protect } = trackAccess(account);
  return {
    protect,
    async addWaysIn(trackUri, rules, spaceKey) {
      const did = account.did!;
      const target = spaceFor(did, spaceKey ?? trackUri.slice(`at://${did}/${NSID.track}/`.length));
      const existing = await listPolicies({ policyCollection: NSID.policy, audioSpaceType: authConfig.AUDIO_SPACE_TYPE }, did, target);
      for (const rule of rules) if (!existing.some(policy => sameRule(policy.rule, rule))) await addPolicy(account, target, rule);
    },
  };
}

const collection = () => NSID.policy as `${string}.${string}.${string}`;

function policySession(auth: Auth<RepoRpc>) {
  if (!auth.did || !auth.rpc) throw new PlainError('sign in to change who can listen.');
  if (!auth.policyEditing) throw new PlainError('sign in again to allow changing who can listen.');
  return { did: auth.did, rpc: auth.rpc };
}

export async function addPolicy(auth: Auth<RepoRpc>, space: string, rule: Rule, title?: string): Promise<void> {
  const { did, rpc } = policySession(auth);
  if (!space.startsWith(`at://${did}/space/`)) throw new PlainError('you can only open your own tracks.');
  await ok(createRecord(rpc, { input: { repo: did, collection: collection(), record: policyRecord(NSID.policy, [space], rule, title) } }));
}
