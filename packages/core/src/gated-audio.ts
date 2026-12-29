import { catalogRevision } from './catalog/changes.ts';
import { PlainError } from './plain-error.ts';
import type { Agent, Auth, Did } from './auth-state.ts';
import { didDocument, pdsEndpoint } from './identity.ts';
import { delegationRefusal, ListenBlocked } from './listen-blocked.ts';
import { fromSpaceWire, spaceXrpcPath, toSpaceWire } from './space-address.ts';

const spaceCredentialPath = '/xrpc/com.atproto.space.';
const credentialMethods = ['authorizeSpaceSync', 'getSpaceCredential'] as const;

export function isSpaceCredentialRequest(url: string): boolean {
	const { pathname } = new URL(url);
	return credentialMethods.some(method => pathname === spaceCredentialPath + method);
}

type SpaceKey = { did(): string };

export interface SpaceAudioTransport<Key extends SpaceKey> {
	keypair(): Promise<Key>;
	fetch(url: string, init: RequestInit): Promise<Response>;
	guard?(): void;
}

export interface GatedAudioSource {
	url: string;
	/** when the credential it was resolved with runs out (ms); headers() mints a new one after that */
	expires: number;
	size: number;
	mimeType: string;
	headers(): Promise<Record<string, string>>;
}

export interface SpaceAudioSdk<Key extends SpaceKey, RecordValue extends Record<string, unknown>> {
	isSpaceAtUriString(value: string): boolean;
	parseSpaceToken(type: 'credential', token: string): { payload: { exp: number } };
	createSpaceSigHeaders(input: { keypair: Key; authorization: string; audience: Did }): Promise<{ headers: Record<string, string> }>;
	encapsulate(key: Did): Promise<{ keyShare: Did; sharedSecret: Uint8Array }>;
	formatMacRequest(profile: 'atproto-space-record', keyShare: Did): string;
	RECORD_MAC_PROFILE: 'atproto-space-record';
	verifyRecord(record: { uri: string; cid: string; value: RecordValue }, params: {
		uri: string; keyShare: Did; sharedSecret: Uint8Array; headers: Headers;
	}): Promise<void>;
	lexParse(text: string, options: { strict: true }): unknown;
	isLexMap(value: unknown): value is RecordValue;
	isCid(value: unknown): value is { toString(): string };
}

export function createGatedAudio<Key extends SpaceKey, RecordValue extends Record<string, unknown>>(
	sdk: SpaceAudioSdk<Key, RecordValue>
) {
	const { isSpaceAtUriString, parseSpaceToken, createSpaceSigHeaders, encapsulate, formatMacRequest,
		RECORD_MAC_PROFILE, verifyRecord, lexParse, isLexMap, isCid } = sdk;

	interface Credential {
		key: Key;
		token: string;
		expires: number;
	}

	const credentials = new WeakMap<Agent, Map<string, Promise<Credential>>>();
	// a resolved source (credential + verified record) per track, kept while its credential lasts, so a press on a
	// track that was resolved ahead (on screen, next in the queue) only has to fetch the audio
	const resolved = new WeakMap<Agent, Map<string, { pending: Promise<GatedAudioSource>; until: number; refused: boolean; revision: number }>>();

	async function mint(agent: Agent, space: string, authorityPds: string, transport: SpaceAudioTransport<Key>): Promise<Credential> {
		const delegation = await agent.handle(spaceXrpcPath('com.atproto.space.getDelegationToken', { space }), { method: 'GET' });
		// the listener's own PDS said no before the space was ever asked: nothing here says who may listen
		if (!delegation.ok) throw await delegationRefusal(delegation);
		const { token: delegationToken } = await delegation.json();
		if (typeof delegationToken !== 'string') throw new Error('invalid space delegation');

		const key = await transport.keypair();
		const request: RequestInit = {
			method: 'POST',
			headers: { 'content-type': 'application/json' },
			body: JSON.stringify({ space: toSpaceWire(space), credentialKey: key.did(), delegationToken }),
			redirect: 'error'
		};
		const address = authorityPds + spaceCredentialPath;
		let response = await transport.fetch(address + credentialMethods[0], request);
		if (response.status === 404) {
			const failure: { error?: string } | undefined = await response.json().catch(() => undefined);
			if (failure?.error === 'UnknownMethod') response = await transport.fetch(address + credentialMethods[1], request);
		}
		if (!response.ok) throw new ListenBlocked('no-access');
		const { credential: token } = await response.json();
		if (typeof token !== 'string') throw new Error('invalid space credential');
		const { payload } = parseSpaceToken('credential', token);
		return { key, token, expires: payload.exp * 1000 };
	}

	async function credentialFor(agent: Agent, space: string, authorityPds: string, transport: SpaceAudioTransport<Key>): Promise<Credential> {
		let cache = credentials.get(agent);
		if (!cache) {
			cache = new Map();
			credentials.set(agent, cache);
		}
		const existing = await cache.get(space)?.catch(() => null);
		if (existing && existing.expires > Date.now() + 30_000) return existing;
		const pending = mint(agent, space, authorityPds, transport);
		cache.set(space, pending);
		try {
			return await pending;
		} catch (error) {
			if (cache.get(space) === pending) cache.delete(space);
			throw error;
		}
	}

	async function signedFetch(transport: SpaceAudioTransport<Key>, credential: Credential, url: string, audience: Did, extra: Record<string, string> = {}) {
		const { headers } = await createSpaceSigHeaders({
			keypair: credential.key,
			authorization: `Atproto-Space-Credential ${credential.token}`,
			audience
		});
		return transport.fetch(url, { headers: { ...headers, ...extra }, redirect: 'error' });
	}

	function isDid(value: string): value is Did {
		return /^did:(plc|web):[^/?#]+$/.test(value);
	}

	function remembered(address: string, auth: Pick<Auth<unknown>, 'agent'>, transport: SpaceAudioTransport<Key>, press: boolean): Promise<GatedAudioSource> {
		const agent = auth.agent;
		if (!agent) return resolveFresh(address, auth, transport);
		let cache = resolved.get(agent);
		if (!cache) {
			cache = new Map();
			resolved.set(agent, cache);
		}
		const kept = cache.get(address);
		// a change to its artist's tracks may have moved this one out of its space
		const revision = catalogRevision(fromSpaceWire(address).split('/')[2] ?? '', 'tracks');
		// a press asks again after a refusal: the listener may have just bought it
		if (kept && kept.revision === revision && kept.until > Date.now() && !(press && kept.refused)) return kept.pending;
		const entry = { pending: resolveFresh(address, auth, transport), until: Date.now() + 60_000, refused: false, revision };
		cache.set(address, entry);
		entry.pending.then(source => { entry.until = source.expires - 60_000; }, error => {
			if (cache.get(address) !== entry) return;
			// an aborted press or a network failure is tried again next time; a refusal holds off warming for ten minutes
			if (error instanceof ListenBlocked) Object.assign(entry, { refused: true, until: Date.now() + 600_000 });
			else cache.delete(address);
		});
		return entry.pending;
	}

	/**
	 * The audio of a gated track for a press: credential, verified record and where to fetch the blob. Without
	 * `validate` it is kept per account until its credential is near expiry, so a track warmed ahead of the press
	 * (on screen, next in the queue) starts with one blob request.
	 */
	function resolveGatedAudio(address: string, auth: Pick<Auth<unknown>, 'agent'>, transport: SpaceAudioTransport<Key>, validate?: (record: RecordValue) => void): Promise<GatedAudioSource> {
		return validate ? resolveFresh(address, auth, transport, validate) : remembered(address, auth, transport, true);
	}

	/** Resolves a gated track ahead of a press; quiet on failure. Whether it resolved says whether this account can play it. */
	function warmGatedAudio(address: string, auth: Pick<Auth<unknown>, 'agent'>, transport: SpaceAudioTransport<Key>): Promise<boolean> {
		return remembered(address, auth, transport, false).then(() => true, () => false);
	}

	async function resolveFresh(address: string, auth: Pick<Auth<unknown>, 'agent'>, transport: SpaceAudioTransport<Key>, validate?: (record: RecordValue) => void): Promise<GatedAudioSource> {
		if (!auth.agent) throw new ListenBlocked('sign-in');
		const uri = fromSpaceWire(address);
		const agent = auth.agent;
		const parts = uri.slice('at://'.length).split('/');
		if (!isSpaceAtUriString(uri) || parts.length !== 7 || parts[1] !== 'space' || parts.some(part => !part)) {
			throw new Error('invalid space record uri');
		}
		const [authority, , type, skey, repo, collection, rkey] = parts;
		if (!isDid(authority) || !isDid(repo)) throw new Error('invalid space record did');
		const space = `at://${authority}/space/${type}/${skey}`;
		const wire = toSpaceWire(space);
		const authorityPds = await pdsEndpoint(authority);
		const repoPds = repo === authority ? authorityPds : await pdsEndpoint(repo);
		const didDoc = await didDocument(repo);
		const kem = didDoc.verificationMethod?.find(method => method.id === `${repo}#atproto_kem`)?.publicKeyMultibase;
		if (!kem) throw new Error('this track has no verification key');
		transport.guard?.();
		const [{ keyShare, sharedSecret }, credential] = await Promise.all([
			encapsulate(`did:key:${kem}`), credentialFor(agent, space, authorityPds, transport)
		]);
		const recordParams = new URLSearchParams({ space: wire, repo, collection, rkey });
		const record = await signedFetch(transport, credential, `${repoPds}/xrpc/com.atproto.space.getRecord?${recordParams}`, repo, {
			'accept-signature': formatMacRequest(RECORD_MAC_PROFILE, keyShare)
		});
		if (!record.ok) throw new PlainError('could not read this protected track');
		const decoded = lexParse(await record.text(), { strict: true });
		if (!isLexMap(decoded) || typeof decoded.uri !== 'string' || typeof decoded.cid !== 'string' || !isLexMap(decoded.value)) {
			throw new Error('invalid protected track');
		}
		const value = { uri: decoded.uri, cid: decoded.cid, value: decoded.value };
		if (value.value.$type !== collection) {
			throw new PlainError('could not verify this protected track');
		}
		try {
			await verifyRecord(value, { uri: toSpaceWire(uri), keyShare, sharedSecret, headers: record.headers });
		} catch {
			throw new PlainError('could not verify this protected track');
		}
		validate?.(value.value);
		const blob = value.value.audioBlob;
		if (!isLexMap(blob) || !isCid(blob.ref) || typeof blob.size !== 'number' || !Number.isSafeInteger(blob.size)
			|| blob.size <= 0 || blob.size > 104_857_600 || typeof blob.mimeType !== 'string' || !playableBlobType(blob.mimeType)) {
			throw new PlainError('this track has no playable audio');
		}
		const blobParams = new URLSearchParams({ space: wire, repo, cid: blob.ref.toString() });
		return {
			url: `${repoPds}/xrpc/com.atproto.space.getBlob?${blobParams}`,
			expires: credential.expires,
			size: blob.size,
			mimeType: blob.mimeType,
			async headers() {
				const current = await credentialFor(agent, space, authorityPds, transport);
				return (await createSpaceSigHeaders({
					keypair: current.key,
					authorization: `Atproto-Space-Credential ${current.token}`, audience: repo
				})).headers;
			}
		};
	}

	async function openGatedAudio(uri: string, auth: Pick<Auth<unknown>, 'agent'>, transport: SpaceAudioTransport<Key>): Promise<Response> {
		const source = await resolveGatedAudio(uri, auth, transport);
		const blob = await transport.fetch(source.url, { headers: await source.headers(), redirect: 'error', cache: 'no-store' });
		if (!blob.ok) throw new PlainError('could not load this protected audio');
		return blob;
	}

	/** Read one blob of a space record the caller already holds, such as a private track's cover. */
	async function openSpaceBlob({ space, repo, cid }: { space: string; repo: string; cid: string }, auth: Pick<Auth<unknown>, 'agent'>, transport: SpaceAudioTransport<Key>): Promise<Response> {
		if (!auth.agent) throw new PlainError('sign in to see this cover');
		const authority = space.slice('at://'.length).split('/')[0];
		if (!isDid(authority) || !isDid(repo) || !/^b[a-z2-7]{20,}$/.test(cid)) throw new Error('invalid space blob');
		const authorityPds = await pdsEndpoint(authority);
		const repoPds = repo === authority ? authorityPds : await pdsEndpoint(repo);
		transport.guard?.();
		const credential = await credentialFor(auth.agent, space, authorityPds, transport);
		const response = await signedFetch(transport, credential, `${repoPds}/xrpc/com.atproto.space.getBlob?${new URLSearchParams({ space: toSpaceWire(space), repo, cid })}`, repo);
		if (!response.ok) throw new PlainError('could not load this cover');
		return response;
	}

	return { credentialFor, signedFetch, resolveGatedAudio, warmGatedAudio, openGatedAudio, openSpaceBlob };
}

/** A PDS that sniffs uploads labels most iPhone .m4a files video/mp4 (an isom/mp42 brand); the audio inside still plays. */
export function playableBlobType(mimeType: string) {
	return /^audio\/[a-z0-9.+-]+$/i.test(mimeType) || mimeType.toLowerCase() === 'video/mp4';
}
