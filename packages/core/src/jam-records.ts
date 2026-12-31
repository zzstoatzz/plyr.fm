import type { Agent, Auth, Did } from './auth-state.ts';
import type { JamTrack } from './jam-connection.ts';
import { spaceXrpcBody } from './space-address.ts';

/** What a person writes to a jam's space, on their own PDS: that they are in it, and each song they add. Unspecced: the shapes may change. */
export const JAM_RECORDS = { member: 'fm.plyr.unspecced.jamMember', entry: 'fm.plyr.unspecced.jamEntry' } as const;
/** A jam keeps the version its host started it with, so a new shape gets a new number and only new jams use it. */
export const JAM_RECORDS_VERSION = 1;
/** Off until the iPhone app that knows these jams has been out a while: the ones before it say a song is queued when the jam refused it. */
export const NEW_JAMS_RECORD: boolean = false;
/** Every song in a jam says who added it, so an account that can't record that listens until it can. */
export const JAM_NEEDS = {
  permission: { words: 'allow jams with this account to add songs.', action: 'allow jams' },
  update: { words: 'update plyr.fm to add songs to this jam.', action: 'update' }
} as const;
export type JamNeed = keyof typeof JAM_NEEDS;

/** How often someone in a jam says they still are, and the silence after which any reader takes them as gone. */
const SEEN_EVERY_MS = 10 * 60_000;
const IDLE_TIMEOUT_SECONDS = 30 * 60;
/** the most writes a host takes at once */
const BATCH = 200;

export interface JamRecords {
  /** The songs, each keyed by the record that says who added it. The records are written behind this. */
  add(tracks: JamTrack[]): JamTrack[];
  arrive(): void;
  /** `left` when the person chose to go; otherwise the record stays until it goes stale. */
  stop(left: boolean): Promise<void>;
  /** The jam ended and its space goes, so nobody can read these any more: they go too. */
  over(): Promise<void>;
}

/** A queue item's key names the record behind it: `{did}/{record key}`. */
export function entryOf(key: string | undefined): { did: Did; rkey: string } | undefined {
  const match = /^(did:(?:plc|web):[^/?#]+)\/([a-zA-Z0-9._:~-]{1,512})$/.exec(key ?? '');
  return match ? { did: match[1] as Did, rkey: match[2] } : undefined;
}

export function jamRecords({ agent, did, space, newRkey, now = () => new Date() }: {
  agent: Agent; did: Did; space: string; newRkey(): string; now?(): Date;
}): JamRecords {
  const { member, entry } = JAM_RECORDS;
  let unwritten: { rkey: string; value: object }[] = [];
  let joinedAt: string | undefined;
  let timer: ReturnType<typeof setInterval> | undefined;
  let stopped = false;
  let work: Promise<void> = Promise.resolve();

  async function write(method: string, body: object) {
    const response = await agent.handle(`/xrpc/com.atproto.space.${method}`, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify(spaceXrpcBody({ space, repo: did, ...body }))
    });
    if (response.ok) return;
    const failure: { error?: string } | undefined = await response.json().catch(() => undefined);
    throw Object.assign(new Error(`jam record failed (${response.status})`), { code: failure?.error });
  }

  /** One write at a time, in order. The jam itself never waits for these, and a failed one is tried again with the next. */
  const next = (step: () => Promise<void>) => work = work.then(step).catch(() => undefined);

  async function flush() {
    while (unwritten.length) {
      const batch = unwritten.slice(0, BATCH);
      try {
        await write('applyWrites', { writes: batch.map(({ rkey, value }) => ({ $type: 'com.atproto.space.applyWrites#create', collection: entry, rkey, value })) });
      } catch (failure) {
        // the last try was saved and only its answer was lost
        if ((failure as { code?: string }).code !== 'RecordAlreadyExists') throw failure;
      }
      unwritten = unwritten.slice(batch.length);
    }
  }

  async function seen() {
    const seenAt = now().toISOString();
    joinedAt ??= seenAt;
    await write('putRecord', { collection: member, rkey: 'self', record: { $type: member, joinedAt, seenAt, idleTimeoutSeconds: IDLE_TIMEOUT_SECONDS } });
  }

  return {
    add(tracks) {
      const createdAt = now().toISOString();
      const added = tracks.map(track => ({ track, rkey: newRkey() }));
      unwritten.push(...added.map(({ track, rkey }) => ({ rkey, value: { $type: entry, track: { uri: track.uri, cid: track.cid }, createdAt } })));
      void next(flush);
      return added.map(({ track, rkey }) => ({ ...track, key: `${did}/${rkey}` }));
    },
    arrive() {
      if (timer || stopped) return;
      const say = () => { void next(seen); void next(flush); };
      say();
      timer = setInterval(say, SEEN_EVERY_MS);
    },
    stop(left) {
      stopped = true;
      clearInterval(timer);
      return left ? next(() => write('deleteRecord', { collection: member, rkey: 'self' })) : work;
    },
    over() {
      stopped = true;
      clearInterval(timer);
      unwritten = [];
      return next(() => write('clearRecords', {}));
    }
  };
}

/** Where an account records what it does in a jam; undefined until its sign-in allows that. */
export function accountRecords({ did, agent, jamRecords: allowed }: Pick<Auth<unknown>, 'did' | 'agent' | 'jamRecords'>, type: string,
  room: { host: string; key: string }, newRkey: () => string) {
  return did && agent && allowed ? jamRecords({ agent, did, space: `at://${room.host}/space/${type}/${room.key}`, newRkey }) : undefined;
}
