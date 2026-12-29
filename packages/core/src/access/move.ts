import { PlainError } from '../plain-error.ts';
import { createClosing } from './close.ts';
import { sameRule, spaceParts, type Policy, type Rule } from './policy.ts';
import type { Audience } from './audience.ts';

// moving a track between who-can-listen choices moves its record: the public
// repo (everyone), a public listing plus its audio in a managed space
// (people you choose), or the artist's private space (only you). the record
// keeps its key everywhere, and the new copy is written before the old one goes,
// so a failure part way leaves the track where it was, or in both places.

type Value = Record<string, unknown>;
type Config = { NSID: { track: string }; AUDIO_SPACE_TYPE: string; SPACE_MANAGING_APP: string; PRIVATE_SPACE_TYPE: string };

export interface MovePorts {
  did: string;
  getPublic(rkey: string): Promise<{ cid: string; value: Value } | undefined>;
  /** resolve to the written record's cid */
  createPublic(rkey: string, record: Value): Promise<string>;
  putPublic(rkey: string, record: Value, swap: string): Promise<string>;
  deletePublic(rkey: string, swap: string): Promise<void>;
  /** a space XRPC call; a failure carries the host's error name as `code` */
  space(method: string, params?: Record<string, string>, body?: object): Promise<unknown>;
  /** read the start of a file one of the artist's own space records names; throws when their PDS doesn't hand it out */
  openSpaceBlob(space: string, cid: string): Promise<void>;
  uploadBlob(bytes: ArrayBuffer, mimeType: string): Promise<Value>;
  fetchBytes(url: string): Promise<{ bytes: ArrayBuffer; type: string }>;
  listPolicies(space: string): Promise<Policy[]>;
  addPolicy(space: string, rule: Rule): Promise<void>;
  removePolicy(policy: Policy): Promise<void>;
}

const object = (value: unknown): value is Value => !!value && typeof value === 'object' && !Array.isArray(value);
const blobCid = (blob: unknown) => object(blob) && object(blob.ref) && typeof blob.ref.$link === 'string' ? blob.ref.$link : undefined;
const code = (error: unknown) => object(error) && typeof error.code === 'string' ? error.code : undefined;
const PRIVATE_POLICY = { $type: 'com.atproto.memberspace.policy', publicRead: false, publicWrite: false, publishPolicy: false, publishMembers: false };

/** a policy edit track owns: a plain rule for this one space, not titled, tied to a release or brokered */
export function editable(policy: Policy): boolean {
  const brokers = policy.rule.kind === 'supporter' || policy.rule.kind === 'purchase' ? policy.rule.brokers : undefined;
  return policy.spaces.length === 1 && !policy.title && !policy.subject && !brokers;
}

/** the plain ways in a track's own space carries; people picked by name are kept apart */
export function ownRules(policies: Policy[]): Policy[] {
  return policies.filter(policy => editable(policy) && policy.rule.kind !== 'members');
}

/** the policy writes that leave exactly `rules` among a space's own ways in */
export function rulesPlan(policies: Policy[], rules: Rule[]): { add: Rule[]; remove: Policy[] } {
  const own = ownRules(policies);
  const kept = new Set<Policy>();
  const add = rules.filter(rule => {
    const match = own.find(policy => !kept.has(policy) && sameRule(policy.rule, rule));
    if (match) kept.add(match);
    return !match;
  });
  return { add, remove: own.filter(policy => !kept.has(policy)) };
}

/** a track record as it's kept in the private space: its audio and cover on the artist's PDS, nothing pointing elsewhere */
export function privateRecordFrom(full: Value, trackNsid: string): Value {
  if (full.$type !== trackNsid || !object(full.audioBlob)) throw new PlainError('only tracks with audio on your PDS can be made private.');
  const record: Value = { ...full };
  for (const key of ['audioUrl', 'audioSpace', 'supportGate']) delete record[key];
  // a cover that couldn't be copied to the PDS keeps its public link rather than going missing
  if (object(record.imageBlob)) delete record.imageUrl;
  return record;
}

export function createTrackMoves(config: Config, ports: MovePorts) {
  const { NSID, PRIVATE_SPACE_TYPE } = config;
  const { closedRecords, managedPolicy, reopenedRecord, requireManagedSpace, spaceFor } = createClosing(config);
  const { did } = ports;
  const privateSpace = `at://${did}/space/${PRIVATE_SPACE_TYPE}/self`;

  async function allow<T>(work: Promise<T>, ...codes: string[]): Promise<T | undefined> {
    try { return await work; } catch (error) { if (codes.includes(code(error) ?? '')) return undefined; throw error; }
  }
  async function ensureManaged(space: string) {
    const parts = spaceParts(space)!;
    await allow(ports.space('com.atproto.space.createSpace', undefined, { spaceType: parts.type, skey: parts.skey, policy: managedPolicy() }), 'SpaceAlreadyExists');
    requireManagedSpace(await ports.space('com.atproto.space.getSpace', { space }), space);
  }
  async function ensurePrivate() {
    await allow(ports.space('com.atproto.space.createSpace', undefined, { spaceType: PRIVATE_SPACE_TYPE, skey: 'self', policy: PRIVATE_POLICY }), 'SpaceAlreadyExists');
    const found = await ports.space('com.atproto.space.getSpace', { space: privateSpace });
    const policy = object(found) && object(found.policy) ? found.policy : undefined;
    if (!policy || policy.$type !== PRIVATE_POLICY.$type || policy.publicRead !== false && policy.publicRead !== undefined) {
      throw new PlainError('your private space is set up in a way plyr.fm can’t use.');
    }
  }
  /** the space and key a closed public record keeps its audio under */
  function closedIn(value: Value): { space: string; rkey: string } | undefined {
    const address = typeof value.audioSpace === 'string' ? value.audioSpace : '';
    const match = /^(at:\/\/[^/]+\/space\/[^/]+\/[^/]+)\/([^/]+)\/([^/]+)\/([^/]+)$/.exec(address);
    if (!match) return undefined;
    if (match[2] !== did || match[3] !== NSID.track) throw new PlainError('this track’s audio is in someone else’s space.');
    return { space: match[1], rkey: match[4] };
  }
  async function spaceCopy(where: { space: string; rkey: string }): Promise<Value> {
    const copy = await ports.space('com.atproto.space.getRecord', { space: where.space, repo: did, collection: NSID.track, rkey: where.rkey });
    if (!object(copy) || !object(copy.value)) throw new PlainError('could not find the audio for this track.');
    return copy.value;
  }
  async function dropSpaceCopy(where: { space: string; rkey: string }, rkey: string) {
    await allow(ports.space('com.atproto.space.deleteRecord', undefined, { space: where.space, repo: did, collection: NSID.track, rkey: where.rkey }), 'RecordNotFound');
    // a space shared with an album keeps its ways in; the track's own space starts empty if it's closed again
    if (spaceParts(where.space)?.skey === rkey) {
      for (const policy of ownRules(await ports.listPolicies(where.space))) await ports.removePolicy(policy);
    }
  }
  async function setRules(space: string, rules: Rule[]) {
    if (!rules.length) throw new PlainError('pick at least one way in.');
    const plan = rulesPlan(await ports.listPolicies(space), rules);
    for (const rule of plan.add) await ports.addPolicy(space, rule);
    for (const policy of plan.remove) await ports.removePolicy(policy);
  }
  async function putSpaceCopy(space: string, rkey: string, record: Value) {
    const write = () => ports.space('com.atproto.space.createRecord', undefined, { space, repo: did, collection: NSID.track, rkey, record });
    // a copy left by an earlier close that didn't finish is replaced
    if (await allow(write(), 'RecordAlreadyExists') === undefined) {
      await ports.space('com.atproto.space.deleteRecord', undefined, { space, repo: did, collection: NSID.track, rkey });
      await write();
    }
    await confirmCopy({ space, rkey }, record);
  }
  /** the copy that's about to be the only one: the PDS answers with it, and with its audio */
  async function confirmCopy(where: { space: string; rkey: string }, record: Value) {
    const wanted = blobCid(record.audioBlob);
    if (!wanted || blobCid((await spaceCopy(where)).audioBlob) !== wanted) throw new PlainError('your PDS didn’t keep this track’s audio. nothing was taken down, try again.');
    await ports.openSpaceBlob(where.space, wanted);
  }
  async function withOwnCover(record: Value): Promise<Value> {
    if (object(record.imageBlob) || typeof record.imageUrl !== 'string') return record;
    const image = await ports.fetchBytes(record.imageUrl).catch(() => undefined);
    if (!image) return record;
    return { ...record, imageBlob: await ports.uploadBlob(image.bytes, image.type) };
  }
  async function readPublic(rkey: string) {
    const found = await ports.getPublic(rkey);
    if (!found) throw new PlainError('could not find this track. reload and try again.');
    return found;
  }
  async function readPrivate(rkey: string): Promise<Value> {
    const found = await ports.space('com.atproto.space.getRecord', { space: privateSpace, repo: did, collection: NSID.track, rkey });
    if (!object(found) || !object(found.value)) throw new PlainError('could not find this track. reload and try again.');
    return found.value;
  }

  /** move a track to `to`, with `rules` as its ways in when that's people you choose
   *  resolves to the public record's cid, to wait for the catalog on; only you has none */
  async function move(rkey: string, from: Audience, to: Audience, rules: Rule[] = []): Promise<string | undefined> {
    if (to === 'supporters' && !rules.length) throw new PlainError('pick at least one way in.');
    if (from === 'only-you') {
      if (to === 'only-you') return;
      const value = await readPrivate(rkey);
      // a move that wrote the public record but couldn't remove the private copy only finishes the removal
      let cid = (await ports.getPublic(rkey))?.cid;
      if (cid) {
        // nothing to write
      } else if (to === 'everyone') {
        cid = await ports.createPublic(rkey, value);
      } else {
        const target = spaceFor(did, rkey);
        await ensureManaged(target);
        const records = closedRecords(value, target, did, rkey);
        await putSpaceCopy(target, rkey, records.protected);
        await setRules(target, rules);
        cid = await ports.createPublic(rkey, records.public);
      }
      await ports.space('com.atproto.space.deleteRecord', undefined, { space: privateSpace, repo: did, collection: NSID.track, rkey });
      return cid;
    }

    const current = await readPublic(rkey);
    const closed = closedIn(current.value);
    if (to === 'supporters') {
      if (closed) { await setRules(closed.space, rules); return current.cid; }
      const target = spaceFor(did, rkey);
      await ensureManaged(target);
      const records = closedRecords(current.value, target, did, rkey);
      await putSpaceCopy(target, rkey, records.protected);
      await setRules(target, rules);
      return await ports.putPublic(rkey, records.public, current.cid);
    }
    if (to === 'everyone') {
      if (!closed) return current.cid;
      const cid = await ports.putPublic(rkey, reopenedRecord(current.value, await spaceCopy(closed)), current.cid);
      await dropSpaceCopy(closed, rkey);
      return cid;
    }
    const full = closed ? reopenedRecord(current.value, await spaceCopy(closed)) : current.value;
    const record = privateRecordFrom(await withOwnCover(full), NSID.track);
    await ensurePrivate();
    await putSpaceCopy(privateSpace, rkey, record);
    await ports.deletePublic(rkey, current.cid);
    if (closed) await dropSpaceCopy(closed, rkey);
    return undefined;
  }

  /** a track gated on the old plyr.fm, with its audio fetched from plyr.fm: put that audio on the artist's PDS and the track
   *  where its old gate said, at the same address. resolves to the public record's cid; only you has none */
  async function bringOver(rkey: string, audio: { bytes: ArrayBuffer; type: string; fileType: string }, to: Audience, rules: Rule[] = []): Promise<string | undefined> {
    const current = await readPublic(rkey);
    if (!Object.hasOwn(current.value, 'supportGate') || Object.hasOwn(current.value, 'audioSpace')) return current.cid;
    if (to === 'supporters' && !rules.length) throw new PlainError('pick at least one way in.');
    const open: Value = { ...current.value };
    for (const key of ['supportGate', 'audioUrl', 'audioFileId', 'originalAudioBlob', 'originalFileId', 'originalFileType']) delete open[key];
    open.audioBlob = await ports.uploadBlob(audio.bytes, audio.type);
    open.fileType = audio.fileType;
    if (to === 'everyone') return await ports.putPublic(rkey, open, current.cid);
    if (to === 'supporters') {
      const target = spaceFor(did, rkey);
      await ensureManaged(target);
      const records = closedRecords(open, target, did, rkey);
      await putSpaceCopy(target, rkey, records.protected);
      await setRules(target, rules);
      return await ports.putPublic(rkey, records.public, current.cid);
    }
    await ensurePrivate();
    await putSpaceCopy(privateSpace, rkey, privateRecordFrom(await withOwnCover(open), NSID.track));
    await ports.deletePublic(rkey, current.cid);
    return undefined;
  }

  return { move, bringOver };
}
