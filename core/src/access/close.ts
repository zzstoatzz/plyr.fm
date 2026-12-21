import { PlainError } from '../plain-error.ts';
// closing moves a track's audio out of its public record into a record in a
// managed space on the artist's PDS; plyr answers who may read that space.

type Value = Record<string, unknown>;
type Config = { NSID: { track: string }; AUDIO_SPACE_TYPE: string; SPACE_MANAGING_APP: string };
const PROTECTED = ['audioBlob', 'originalAudioBlob', 'audioFileId', 'originalFileId', 'originalFileType'] as const;
const object = (value: unknown): value is Value => !!value && typeof value === 'object' && !Array.isArray(value);

export function createClosing({ NSID, AUDIO_SPACE_TYPE, SPACE_MANAGING_APP }: Config) {
  const spaceFor = (did: string, skey: string) => `at://${did}/space/${AUDIO_SPACE_TYPE}/${skey}`;
  const spaceRecordUri = (space: string, did: string, rkey: string) => `${space}/${did}/${NSID.track}/${rkey}`;

  function managedPolicy() {
    return { $type: 'com.atproto.managedspace.policy', managingApp: SPACE_MANAGING_APP };
  }

  /** a space plyr can answer for, or an error saying why not */
  function requireManagedSpace(value: unknown, space: string): void {
    if (!object(value) || value.space !== space || !object(value.policy) || value.policy.$type !== 'com.atproto.managedspace.policy') {
      throw new PlainError('that space already exists with a different kind of access. pick another name.');
    }
    if (value.policy.managingApp !== SPACE_MANAGING_APP) throw new PlainError('another app manages who can listen to that space.');
  }

  /** split a public track record into the closed public record and the protected copy that holds its audio */
  function closedRecords(current: Value, space: string, did: string, rkey: string): { public: Value; protected: Value } {
    // a stale page can offer to close a track that's already closed; say that, not that its audio is missing
    if ('audioSpace' in current || 'supportGate' in current) throw new PlainError('this track is already closed. reload to see who can listen.');
    if (current.$type !== NSID.track || !object(current.audioBlob)) throw new PlainError('only tracks with audio on your PDS can be closed.');
    const open: Value = { ...current };
    const protectedCopy: Value = { $type: NSID.track, title: current.title, artist: current.artist, createdAt: current.createdAt };
    for (const key of ['fileType', 'duration', ...PROTECTED] as const) if (key in current) protectedCopy[key] = current[key];
    for (const key of [...PROTECTED, 'audioUrl'] as const) delete open[key];
    open.audioSpace = spaceRecordUri(space, did, rkey);
    if (open.downloadPolicy !== 'supporters') delete open.downloadPolicy;
    return { public: open, protected: protectedCopy };
  }

  /** put the protected audio back on the public record */
  function reopenedRecord(current: Value, protectedCopy: Value): Value {
    if (current.$type !== NSID.track || typeof current.audioSpace !== 'string') throw new PlainError('this track is not closed.');
    if (!object(protectedCopy.audioBlob)) throw new PlainError('could not find the audio for this track.');
    const open: Value = { ...current };
    delete open.audioSpace;
    delete open.supportGate;
    for (const key of PROTECTED) if (key in protectedCopy) open[key] = protectedCopy[key];
    return open;
  }

  return { spaceFor, spaceRecordUri, managedPolicy, requireManagedSpace, closedRecords, reopenedRecord };
}
