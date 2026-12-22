import { assertPublicCollection } from './track-reference.ts';
import { repoOk as ok, getRecord, createRecord, type RepoRpc } from './repo-rpc.ts';
import { sameRecord, type CreateOperation, type CreateStorage } from './create-operation.ts';
import { PlainError } from '../plain-error.ts';

type Nsid = `${string}.${string}.${string}`;
export type CreateResult = { state: 'accepted'; uri: string; cid: string } | { state: 'missing' | 'different'; uri: string };

export class CreateUnconfirmed extends PlainError {
  constructor() { super('could not confirm creation. check its status before trying again.'); }
}

export function recordCreator(rpc: RepoRpc, storage: CreateStorage, assertSession: () => void, listCollection: string) {
  async function accepted(operation: CreateOperation, cid: string): Promise<CreateResult> {
    try { await storage.accept(operation, cid); } catch { /* The durable original intent can still reconcile this accepted record. */ }
    return { state: 'accepted', uri: operation.uri, cid };
  }

  async function check(operation: CreateOperation): Promise<CreateResult> {
    assertSession();
    if (operation.cid) return { state: 'accepted', uri: operation.uri, cid: operation.cid };
    const response = await getRecord(rpc, {
      params: { repo: operation.owner, collection: operation.collection as Nsid, rkey: operation.rkey },
    });
    assertSession();
    if (!response.ok && response.data.error === 'RecordNotFound') return { state: 'missing', uri: operation.uri };
    const found = ok(response);
    if (found.uri !== operation.uri || !found.cid) throw new CreateUnconfirmed();
    if (!sameRecord(found.value, operation.record)) return { state: 'different', uri: operation.uri };
    return accepted(operation, found.cid);
  }

  async function send(operation: CreateOperation): Promise<CreateResult> {
    assertPublicCollection(operation.record, listCollection);
    assertSession();
    try {
      const result = await ok(createRecord(rpc, { input: {
        repo: operation.owner, collection: operation.collection as Nsid, rkey: operation.rkey, record: operation.record,
      } }));
      if (result.uri !== operation.uri || !result.cid) throw new CreateUnconfirmed();
      return accepted(operation, result.cid);
    } catch {
      const result = await check(operation).catch(() => { throw new CreateUnconfirmed(); });
      if (result.state !== 'missing') return result;
      throw new CreateUnconfirmed();
    }
  }

  return {
    check,
    async create(operation: CreateOperation, handedOff?: () => Promise<void>) {
      await storage.put(operation);
      await handedOff?.();
      return send(operation);
    },
    async retry(operation: CreateOperation) {
      const result = await check(operation);
      return result.state === 'missing' ? send(operation) : result;
    },
  };
}

/**
 * Clears the creates the PDS already took (they are saved; indexing is best-effort) and says whether any is still
 * unconfirmed, so a finished album or playlist doesn't hold up the next one until someone presses "done".
 */
export async function clearAcceptedCreates(operations: readonly CreateOperation[], creator: Pick<ReturnType<typeof recordCreator>, 'check'>, storage: Pick<CreateStorage, 'delete'>) {
  let waiting = false;
  for (const operation of operations) {
    const result = await creator.check(operation).catch((failure: unknown) => {
      // a read that failed leaves it waiting; an account switch mid-check is its own message
      if (failure instanceof PlainError && !(failure instanceof CreateUnconfirmed)) throw failure;
      return undefined;
    });
    if (result?.state === 'accepted') await storage.delete(operation);
    else waiting = true;
  }
  return waiting;
}
