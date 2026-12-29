import type { Agent } from '../auth-state.ts';
import { fromSpaceWireDeep, spaceXrpcBody, spaceXrpcPath } from '../space-address.ts';
import { createTrackMoves, type MovePorts } from './move.ts';
import { policyRecord } from './policy.ts';
import { listPolicies } from './policy-read.ts';
import { PlainError } from '../plain-error.ts';
import { imageUpload } from '../publishing/image-upload.ts';

// the moves between who-can-listen choices, spoken to the artist's own PDS
// through their signed-in agent; web and iOS both use this.

type Config = { NSID: { track: string; policy: string }; AUDIO_SPACE_TYPE: string; SPACE_MANAGING_APP: string; PRIVATE_SPACE_TYPE: string };
type Value = Record<string, unknown>;

export class MoveRequestError extends PlainError {
  readonly code: string;
  constructor(code: string, message = 'could not change who can listen. try again.') { super(message); this.code = code; }
}
const object = (value: unknown): value is Value => !!value && typeof value === 'object' && !Array.isArray(value);
function written(result: unknown): string {
  if (!object(result) || typeof result.cid !== 'string') throw new PlainError('your PDS didn’t confirm the track. reload and try again.');
  return result.cid;
}

export function agentTrackMoves(config: Config, agent: Agent, did: string, still: () => void = () => {}) {
  async function call(method: string, params?: Record<string, string>, body?: object | ArrayBuffer, contentType = 'application/json') {
    still();
    const response = await agent.handle(spaceXrpcPath(method, params), body === undefined ? { method: 'GET' } : {
      method: 'POST', headers: { 'content-type': contentType },
      body: body instanceof ArrayBuffer ? body : JSON.stringify(spaceXrpcBody(body)),
    });
    const value: unknown = fromSpaceWireDeep(await response.json().catch(() => ({})));
    still();
    if (!response.ok) {
      const name = object(value) && typeof value.error === 'string' ? value.error : 'Unavailable';
      throw new MoveRequestError(name, name === 'InvalidSwap' ? 'this track changed elsewhere. reload and try again.' : undefined);
    }
    return value;
  }
  const track = config.NSID.track, policies = config.NSID.policy;
  const ports: MovePorts = {
    did,
    async getPublic(rkey) {
      try {
        const found = await call('com.atproto.repo.getRecord', { repo: did, collection: track, rkey });
        return object(found) && typeof found.cid === 'string' && object(found.value) ? { cid: found.cid, value: found.value } : undefined;
      } catch (error) { if (error instanceof MoveRequestError && error.code === 'RecordNotFound') return undefined; throw error; }
    },
    createPublic: async (rkey, record) => written(await call('com.atproto.repo.createRecord', undefined, { repo: did, collection: track, rkey, record })),
    putPublic: async (rkey, record, swap) => written(await call('com.atproto.repo.putRecord', undefined, { repo: did, collection: track, rkey, record, swapRecord: swap })),
    async deletePublic(rkey, swap) { await call('com.atproto.repo.deleteRecord', undefined, { repo: did, collection: track, rkey, swapRecord: swap }); },
    space: (method, params, body) => call(method, params, body),
    async openSpaceBlob(space, cid) {
      still();
      const response = await agent.handle(spaceXrpcPath('com.atproto.space.getBlob', { space, repo: did, cid }), { method: 'GET', headers: { range: 'bytes=0-1023' } });
      // one chunk is proof enough, and a PDS that ignores the range would send the whole song
      const reader = response.body?.getReader?.();
      const first = reader ? (await reader.read()).value : undefined;
      void reader?.cancel().catch(() => {});
      still();
      if (!response.ok || reader && !first?.length) throw new MoveRequestError('BlobUnavailable', 'your PDS couldn’t open this track’s audio in its new place. nothing was taken down, try again.');
    },
    async uploadBlob(bytes, mimeType) {
      const result = await call('com.atproto.repo.uploadBlob', undefined, bytes, mimeType);
      if (!object(result) || !object(result.blob)) throw new PlainError('your PDS didn’t take the file. try again.');
      return result.blob;
    },
    async fetchBytes(url) {
      const response = await fetch(url);
      if (!response.ok) throw new PlainError('could not read the cover.');
      return { bytes: imageUpload(await response.arrayBuffer()), type: response.headers.get('content-type') ?? 'image/jpeg' };
    },
    listPolicies: space => listPolicies({ policyCollection: policies, audioSpaceType: config.AUDIO_SPACE_TYPE }, did, space),
    async addPolicy(space, rule) {
      await call('com.atproto.repo.createRecord', undefined, { repo: did, collection: policies, record: policyRecord(policies, [space], rule) });
    },
    async removePolicy(policy) {
      await call('com.atproto.repo.deleteRecord', undefined, { repo: did, collection: policies, rkey: policy.rkey, swapRecord: policy.cid });
    },
  };
  return createTrackMoves(config, ports);
}
