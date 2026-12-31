import { PlainError } from './plain-error.ts';
import type { AuthConfig } from './auth-config.ts';
import type { Agent, Auth, Did } from './auth-state.ts';
import { createGatedAudio, type SpaceAudioSdk, type SpaceAudioTransport } from './gated-audio.ts';
import { didDocument, pdsEndpoint } from './identity.ts';
import { spaceXrpcBody, spaceXrpcPath, toSpaceWire } from './space-address.ts';
import { postCoordinator } from './coordinator-post.ts';
import { JamEnded, type JamPeople } from './jam-connection.ts';
import { canonicalId } from './record-ids.ts';
import { entryOf, JAM_RECORDS, JAM_NEEDS, JAM_RECORDS_VERSION } from './jam-records.ts';
import type { JamTrack } from './jam-connection.ts';

export interface InitialJam {
  queue: JamTrack[];
  recordsVersion?: number;
  index?: number;
  playing?: boolean;
  positionMs?: number;
}

/** What someone who may come in sees before they do. */
export interface JamDoor { here: JamPeople; /** the id of the track that's on */ track?: string; playing: boolean }

export class JamNotStarted extends Error {}
export class JamAccessDenied extends Error {}

type JamConfig = Pick<AuthConfig, 'JAM_SPACE' | 'JAM_COORDINATOR_URL' | 'JAM_SERVICE_AUDIENCE' | 'JAM_JOIN_METHOD'>;

export function parseJamTrackSnapshot(value: unknown) {
  if (!value || typeof value !== 'object' || !('trackId' in value) || typeof value.trackId !== 'string'
    || !('cid' in value) || typeof value.cid !== 'string' || !('playing' in value) || typeof value.playing !== 'boolean'
    || !('positionMs' in value) || typeof value.positionMs !== 'number' || !Number.isSafeInteger(value.positionMs) || value.positionMs < 0) {
    throw new PlainError('could not read this jam.');
  }
  const recordsVersion = 'recordsVersion' in value && typeof value.recordsVersion === 'number' ? value.recordsVersion : undefined;
  if (recordsVersion !== undefined && recordsVersion !== JAM_RECORDS_VERSION) throw new PlainError(JAM_NEEDS.update.words);
  return { recordsVersion, trackId: value.trackId, cid: value.cid, playing: value.playing, positionMs: value.positionMs };
}

export function createJamSpace<Key extends { did(): string }, Value extends Record<string, unknown>>(
  config: JamConfig, sdk: SpaceAudioSdk<Key, Value>
) {
  const { credentialFor, signedFetch } = createGatedAudio(sdk);
  const { isSpaceAtUriString, encapsulate, formatMacRequest, RECORD_MAC_PROFILE, verifyRecord, isLexMap, lexParse } = sdk;
  const { JAM_SPACE, JAM_COORDINATOR_URL, JAM_SERVICE_AUDIENCE, JAM_JOIN_METHOD } = config;

  const { type, collection } = JAM_SPACE;

  function jamSpace(agent: Agent, did: Did, host: Did, key: string, transport: SpaceAudioTransport<Key>) {
    if (!/^did:(plc|web):[^/?#]+$/.test(host) || !/^[a-zA-Z0-9_-]{1,64}$/.test(key)) {
      throw new Error('invalid jam link');
    }

    const space = `at://${host}/space/${type}/${key}`;
    const record = { space, repo: host, collection, rkey: 'self' };

    async function hostWrite(method: string, body: object) {
      if (did !== host) throw new PlainError('only the host can change this jam');
      const response = await agent.handle(`/xrpc/com.atproto.${method}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(spaceXrpcBody(body))
      });
      if (response.ok) return true;
      if (method === 'space.createSpace' && response.status === 400) {
        const body: { error?: string } | undefined = await response.json().catch(() => undefined);
        if (body?.error === 'SpaceAlreadyExists') return false;
      }
      throw new Error(`jam request failed (${response.status})`);
    }

    /** a public jam lets in anyone who has the link; otherwise only the people the host invited. whoever is in can write their own records there */
    const policy = (open: boolean) => ({
      $type: 'com.atproto.memberspace.policy',
      publicRead: open, publicWrite: open, publishPolicy: false, publishMembers: false
    });

    /** One record from anyone's part of the space, checked against its author's key. */
    async function readRecord(repo: Did, name: string, rkey: string, allowMissing = false): Promise<Value | undefined> {
      const [authorityPds, endpoint, doc] = await Promise.all([pdsEndpoint(host), pdsEndpoint(repo), didDocument(repo)]);
      const kem = doc.verificationMethod?.find(method => method.id === `${repo}#atproto_kem`)?.publicKeyMultibase;
      if (!kem) throw new Error('jam record has no verification key');
      const [{ keyShare, sharedSecret }, credential] = await Promise.all([
        encapsulate(`did:key:${kem}`),
        credentialFor(agent, space, authorityPds, transport)
      ]);
      const response = await signedFetch(
        transport, credential,
        `${endpoint}${spaceXrpcPath('com.atproto.space.getRecord', { space, repo, collection: name, rkey })}`, repo,
        { 'accept-signature': formatMacRequest(RECORD_MAC_PROFILE, keyShare) }
      );
      if (!response.ok) {
        if (allowMissing) {
          const body: { error?: string } | undefined = await response.json().catch(() => undefined);
          if (response.status === 404 || body?.error === 'RecordNotFound' || body?.error === 'RepoNotFound') return undefined;
        }
        throw new PlainError('could not read this jam');
      }
      const decoded = lexParse(await response.text(), { strict: true });
      if (!isLexMap(decoded) || typeof decoded.uri !== 'string' || typeof decoded.cid !== 'string' || !isLexMap(decoded.value)) {
        throw new Error('invalid jam record');
      }
      const value = { uri: decoded.uri, cid: decoded.cid, value: decoded.value };
      const uri = `${space}/${repo}/${name}/${rkey}`;
      if (!isSpaceAtUriString(uri)) throw new Error('invalid jam record uri');
      if (value.value.$type !== name) throw new PlainError('could not verify this jam');
      try {
        await verifyRecord(value, { uri: toSpaceWire(uri), keyShare, sharedSecret, headers: response.headers });
      } catch {
        throw new PlainError('could not verify this jam');
      }
      return value.value;
    }

    return {
      /** Who added a song: the person its key names, once their own record says so too. */
      async addedBy(item: Pick<JamTrack, 'uri' | 'key'>): Promise<Did | undefined> {
        const entry = entryOf(item.key);
        if (!entry) return undefined;
        const record = await readRecord(entry.did, JAM_RECORDS.entry, entry.rkey, true);
        return record && isLexMap(record.track) && record.track.uri === item.uri ? entry.did : undefined;
      },
      create: (open = false) => hostWrite('space.createSpace', { spaceType: type, skey: key, policy: policy(open) }),
      setOpen: (open: boolean) => hostWrite('space.updateSpace', { space, policy: policy(open) }),
      invite: (member: Did) => hostWrite('memberspace.putMembers', {
        space, members: [{ did: member, read: true, write: true }]
      }),
      publish: (snapshot: object) => hostWrite('space.putRecord', {
        ...record, record: { ...snapshot, $type: collection }
      }),
      read: (allowMissing = false): Promise<unknown> => readRecord(host, collection, 'self', allowMissing)
    };
  }

  /** Asks the coordinator something about a jam, with the account's proof that it may come in. `more` is read last, so a jam starts where the sound is by then. */
  async function ask(path: 'join' | 'door', auth: Pick<Auth<unknown>, 'agent'>, host: Did, key: string, headers: Record<string, string>, more?: () => object) {
    if (!auth.agent) throw new PlainError('sign in to join this jam');
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 15_000);
    try {
      const space = `at://${host}/space/${JAM_SPACE.type}/${key}`;
      const [service, delegation] = await Promise.all([
        auth.agent.handle(`/xrpc/com.atproto.server.getServiceAuth?${new URLSearchParams({ aud: JAM_SERVICE_AUDIENCE, lxm: JAM_JOIN_METHOD })}`, { signal: controller.signal }),
        auth.agent.handle(spaceXrpcPath('com.atproto.space.getDelegationToken', { space }), { method: 'GET', signal: controller.signal })
      ]);
      if (!service.ok) throw new PlainError('enable jams again to allow real-time playback');
      if (delegation.status === 403) throw new JamAccessDenied('your account cannot access this jam');
      if (!delegation.ok) throw new PlainError('your account cannot access this jam');
      const serviceBody = await service.json() as { token?: unknown };
      const delegationBody = await delegation.json() as { token?: unknown };
      if (typeof serviceBody.token !== 'string' || typeof delegationBody.token !== 'string') throw new PlainError('could not authorize this jam');
      const response = await postCoordinator(`${JAM_COORDINATOR_URL}/v1/jams/${path}`, {
        headers: { 'content-type': 'application/json', ...headers }, signal: controller.signal,
        body: JSON.stringify({ host, key, serviceToken: serviceBody.token, delegationToken: delegationBody.token, ...more?.() })
      });
      const body: unknown = await response.json();
      if (response.status === 409 && body && typeof body === 'object' && 'error' in body && body.error === 'JamEnded') throw new JamEnded('moved' in body ? body.moved : undefined);
      if (response.status === 409) throw new JamNotStarted('the host hasn’t started this jam yet.');
      if (response.status === 403) throw new JamAccessDenied('your account cannot access this jam');
      if (!response.ok || !body || typeof body !== 'object') throw new PlainError('could not connect to this jam');
      return body;
    } finally { clearTimeout(timer); }
  }

  /** `headers` carries the native Origin the coordinator binds the ticket to; browsers send their own. */
  async function joinJam(auth: Pick<Auth<unknown>, 'agent'>, host: Did, key: string, initial?: InitialJam | (() => InitialJam), headers: Record<string, string> = {}): Promise<{ ticket: string; websocketUrl: string }> {
    const body = await ask('join', auth, host, key, headers, () => ({ initial: typeof initial === 'function' ? initial() : initial }));
    if (!('ticket' in body) || typeof body.ticket !== 'string') throw new PlainError('could not connect to this jam');
    const socket = new URL('/v1/jams/socket', JAM_COORDINATOR_URL);
    socket.protocol = socket.protocol === 'https:' ? 'wss:' : 'ws:';
    socket.searchParams.set('ticket', body.ticket);
    return { ticket: body.ticket, websocketUrl: socket.toString() };
  }

  /** Who is in a jam and what's on, for an account it lets in, before joining. */
  async function atTheDoor(auth: Pick<Auth<unknown>, 'agent'>, host: Did, key: string, headers: Record<string, string> = {}): Promise<JamDoor> {
    const body = await ask('door', auth, host, key, headers);
    if (!('people' in body) || !Array.isArray(body.people) || !body.people.every(did => typeof did === 'string')
      || !('count' in body) || typeof body.count !== 'number') throw new PlainError('could not read this jam');
    const away = 'away' in body && Array.isArray(body.away) ? body.away.filter(did => typeof did === 'string') : [];
    return { here: { people: body.people, count: body.count, away }, ...('track' in body && typeof body.track === 'string' ? { track: canonicalId(body.track) } : {}),
      playing: 'playing' in body && body.playing === true };
  }

  return { jamSpace, joinJam, atTheDoor };
}
