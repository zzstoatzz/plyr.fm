import { AUDIO_CONTAINERS, containerFromContentType, containerFromFileType } from '../audio-format.ts';
import type { Auth } from '../auth-state.ts';
import { postCoordinator } from '../coordinator-post.ts';
import { PlainError } from '../plain-error.ts';
import type { UploadConfig } from './upload-transport.ts';

/**
 * The audio a track of yours has had. plyr.fm keeps what you replace, for you alone: the list isn't in your records, and
 * nobody else can open an earlier version. Putting one back is a change of the track like any other, made from here.
 */
export interface TrackVersion {
  id: number;
  /** 1 for the oldest plyr.fm has */
  number: number;
  /** what the track plays now */
  current: boolean;
  /** when it went up, in ms */
  since?: number;
  /** plays it, for a few hours */
  url: string;
  /** the address the track's record gave, when plyr.fm holds that file; without one the audio was a blob on your PDS */
  audioUrl?: string;
  blobCid?: string;
  contentType?: string;
  fileType: string;
  durationSeconds?: number;
  sizeBytes?: number;
}

export interface TrackVersions {
  /** newest first */
  versions: TrackVersion[];
  /** what your earlier versions take up, across all your tracks */
  usedBytes: number;
  roomBytes: number;
}

const text = (value: unknown) => typeof value === 'string' && value ? value : undefined;
const count = (value: unknown) => typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : undefined;

function readVersion(value: unknown, number: number): TrackVersion {
  const it = (value ?? {}) as Record<string, unknown>;
  const id = count(it.id), url = text(it.url), contentType = text(it.contentType);
  if (id === undefined || !url || new URL(url).protocol !== 'https:') throw new Error('invalid track version.');
  const container = containerFromFileType(text(it.fileType)) ?? containerFromContentType(contentType);
  return {
    id, number, current: it.current === true, since: count(it.since), url, audioUrl: text(it.audioUrl), blobCid: text(it.blobCid),
    contentType: contentType ?? (container && AUDIO_CONTAINERS[container].contentType),
    fileType: text(it.fileType) ?? (container ? AUDIO_CONTAINERS[container].fileType : 'audio'),
    durationSeconds: count(it.durationSeconds), sizeBytes: count(it.sizeBytes)
  };
}

/** The versions of one of the signed-in artist's own public tracks. */
export async function readTrackVersions(config: UploadConfig, agent: NonNullable<Auth<unknown>['agent']>, uri: string, signal?: AbortSignal): Promise<TrackVersions> {
  const issued = await agent.handle(`/xrpc/com.atproto.server.getServiceAuth?${new URLSearchParams({ aud: config.UPLOAD_SERVICE_AUDIENCE, lxm: config.UPLOAD_AUTHORIZE_METHOD })}`, { signal });
  const token: unknown = issued.ok ? await issued.json() : undefined;
  if (!token || typeof token !== 'object' || !('token' in token) || typeof token.token !== 'string') throw new PlainError('could not verify your account.');
  const response = await postCoordinator(`${config.UPLOAD_COORDINATOR_URL}/v1/tracks/versions`, { signal, redirect: 'error', cache: 'no-store',
    headers: { 'content-type': 'application/json' }, body: JSON.stringify({ serviceToken: token.token, recordUri: uri }) });
  if (!response.ok) throw new PlainError('could not load earlier versions.');
  const answer = await response.json() as { versions?: unknown; usedBytes?: unknown; roomBytes?: unknown };
  if (!Array.isArray(answer.versions)) throw new Error('invalid track versions.');
  const listed = answer.versions;
  return { versions: listed.map((version, index) => readVersion(version, listed.length - index)), usedBytes: count(answer.usedBytes) ?? 0, roomBytes: count(answer.roomBytes) ?? 0 };
}

/**
 * What the record says to play a version plyr.fm holds, however long it is: nothing is downloaded or uploaded. The
 * original goes back beside it if the artist's PDS still has it. Undefined for a version that was a blob on the PDS,
 * whose bytes have to go up again (`versionFile`).
 */
export async function pointAtVersion(version: TrackVersion, agent: NonNullable<Auth<unknown>['agent']>, did: string) {
  if (!version.audioUrl) return;
  const { audioUrl, blobCid, contentType, sizeBytes, fileType, durationSeconds: duration } = version;
  const kept = blobCid && contentType && sizeBytes && await agent.handle(`/xrpc/com.atproto.sync.getBlob?${new URLSearchParams({ did, cid: blobCid })}`, { method: 'HEAD' })
    .then(answer => answer.ok, () => false);
  return { audioUrl, fileType, duration, ...(kept ? { original: { $type: 'blob', ref: { $link: blobCid }, mimeType: contentType, size: sizeBytes } } : {}) };
}

/** The bytes of a version that was a blob, for a file to replace the audio with. A PDS drops a blob nothing names. */
export async function versionFile(version: TrackVersion, title: string, fetcher: typeof fetch = fetch): Promise<{ bytes: ArrayBuffer; name: string; type: string }> {
  const response = await fetcher(version.url, { credentials: 'omit', cache: 'no-store', referrerPolicy: 'no-referrer' });
  if (!response.ok) throw new PlainError('could not read that version.');
  const type = version.contentType ?? response.headers.get('content-type') ?? 'audio/mpeg';
  return { bytes: await response.arrayBuffer(), name: `${title.replaceAll('/', '-')}.${version.fileType}`, type };
}
