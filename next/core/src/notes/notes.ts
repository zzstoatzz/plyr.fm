import { PlainError } from '../plain-error.ts';
import type { Policy, Rule } from '../access/policy.ts';
import { spaceParts } from '../access/policy.ts';
import { createClosing } from '../access/close.ts';

// a voice note is one track record in its own managed space in the sender's
// repo, plus one public `members` policy naming the person it's for. there is
// no public track record: the policy is the note's only public trace, and the
// key that lets the recipient in. sending writes the note before the key;
// unsending takes the key away first.

type Value = Record<string, unknown>;
type Config = { NSID: { track: string }; AUDIO_SPACE_TYPE: string; SPACE_MANAGING_APP: string };

const NOTE_PREFIX = 'note-';
const RKEY = /^[a-zA-Z0-9_-]{1,59}$/;
const DID = /^did:[a-z]+:[a-zA-Z0-9._:%-]+$/;

export interface NotePorts {
  did: string;
  /** a space XRPC call; a failure carries the host's error name as `code` */
  space(method: string, params?: Record<string, string>, body?: object): Promise<unknown>;
  listPolicies(space: string): Promise<Policy[]>;
  addPolicy(space: string, rule: Rule): Promise<void>;
  removePolicy(policy: Policy): Promise<void>;
}

export interface NewNote {
  /** the note's record key, a fresh TID */
  rkey: string;
  /** the DID of the one person who may listen */
  recipient: string;
  /** the sender's name as it goes on the record's `artist` */
  sender: string;
  audioBlob: Value;
  fileType: string;
  /** whole seconds */
  duration: number;
  title?: string;
  createdAt?: string;
}

/** the space key a note with this record key lives under */
export function noteSkey(rkey: string): string {
  if (!RKEY.test(rkey)) throw new Error('invalid voice note id.');
  return NOTE_PREFIX + rkey;
}

/** is `space` a voice note's own space (of plyr's audio space type)? */
export function isNoteSpace(space: string, audioSpaceType: string): boolean {
  const parts = spaceParts(space);
  return !!parts && parts.type === audioSpaceType && parts.skey.startsWith(NOTE_PREFIX);
}

const object = (value: unknown): value is Value => !!value && typeof value === 'object' && !Array.isArray(value);
const code = (error: unknown) => object(error) && typeof error.code === 'string' ? error.code : undefined;

export function createNotes(config: Config, ports: NotePorts) {
  const { NSID } = config;
  const { managedPolicy, requireManagedSpace, spaceFor } = createClosing(config);
  const { did } = ports;

  async function allow<T>(work: Promise<T>, ...codes: string[]): Promise<T | undefined> {
    try { return await work; } catch (error) { if (codes.includes(code(error) ?? '')) return undefined; throw error; }
  }

  /** the note's own space, made for it */
  function noteSpace(rkey: string) {
    return spaceFor(did, noteSkey(rkey));
  }

  function noteRecord(note: NewNote): Value {
    if (!object(note.audioBlob)) throw new PlainError('record something first.');
    if (!Number.isInteger(note.duration) || note.duration < 0) throw new Error('invalid voice note length.');
    return {
      $type: NSID.track,
      title: note.title?.trim() || 'voice note',
      artist: note.sender,
      fileType: note.fileType,
      duration: note.duration,
      audioBlob: note.audioBlob,
      createdAt: note.createdAt ?? new Date().toISOString(),
    };
  }

  /** write the note into its own space, then let the recipient in. resolves to the note's space */
  async function send(note: NewNote): Promise<string> {
    if (!DID.test(note.recipient)) throw new PlainError('pick who it’s for.');
    if (note.recipient === did) throw new PlainError('pick someone other than yourself.');
    const record = noteRecord(note);
    const space = noteSpace(note.rkey);
    const parts = spaceParts(space)!;
    await allow(ports.space('com.atproto.space.createSpace', undefined, { spaceType: parts.type, skey: parts.skey, policy: managedPolicy() }), 'SpaceAlreadyExists');
    requireManagedSpace(await ports.space('com.atproto.space.getSpace', { space }), space);
    // a send that stopped after writing the note just finishes
    await allow(ports.space('com.atproto.space.createRecord', undefined, { space, repo: did, collection: NSID.track, rkey: note.rkey, record }), 'RecordAlreadyExists');
    const existing = await ports.listPolicies(space);
    const forRecipient = existing.some(policy => policy.rule.kind === 'members' && policy.rule.members.length === 1 && policy.rule.members[0] === note.recipient);
    if (!forRecipient) await ports.addPolicy(space, { kind: 'members', members: [note.recipient] });
    return space;
  }

  /** take the recipient's way in away, then the note itself */
  async function unsend(rkey: string): Promise<void> {
    const space = noteSpace(rkey);
    for (const policy of await ports.listPolicies(space)) {
      // a policy that also opens other spaces isn't the note's to remove
      if (policy.spaces.length === 1) await ports.removePolicy(policy);
    }
    await allow(ports.space('com.atproto.space.deleteRecord', undefined, { space, repo: did, collection: NSID.track, rkey }), 'RecordNotFound', 'SpaceNotFound');
  }

  return { send, unsend, noteSpace };
}
