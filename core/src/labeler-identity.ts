import { PlainError } from './plain-error.ts';
import type { Agent } from './auth-state.ts';

/**
 * Pointing the moderation account's identity at next's labeler: its label key and where its
 * labels are served. Only the account itself can change that, through its own host, with a code
 * the host emails to it.
 */
export const LABELER = {
	did: 'did:plc:xnk7t5cvnnvzkmbf7wpss527',
	handle: 'moderation.plyr.fm',
	/** next's public label key (LABELER_SIGNING_KEY on api.next) */
	key: 'did:key:zQ3shtuWTuinYgcirQaq2D3hQL5GTMGWnEeRvTq5jxGcvVCG2',
	endpoint: 'https://api.next.plyr.fm'
} as const;

export const IDENTITY_SCOPE = 'identity:*';

type Service = { type: string; endpoint: string };
export type PlcData = {
	verificationMethods: Record<string, string>;
	services: Record<string, Service>;
	rotationKeys?: string[];
	alsoKnownAs?: string[];
};

/** the account's identity as the PLC directory holds it now */
export async function currentIdentity(did: string = LABELER.did, fetcher: typeof fetch = fetch): Promise<PlcData> {
	const response = await fetcher(`https://plc.directory/${did}/data`);
	if (!response.ok) throw new PlainError("couldn't read the account's identity.");
	return await response.json() as PlcData;
}

export function pointsAtNext(data: PlcData): boolean {
	return data.verificationMethods?.atproto_label === LABELER.key
		&& data.services?.atproto_labeler?.endpoint === LABELER.endpoint;
}

/** everything else on the identity (its host, its signing key, its handle) stays as it is */
export function labelerChange(data: PlcData) {
	return {
		verificationMethods: { ...data.verificationMethods, atproto_label: LABELER.key },
		services: { ...data.services, atproto_labeler: { type: 'AtprotoLabeler', endpoint: LABELER.endpoint } }
	};
}

async function call(agent: Agent, method: string, body?: unknown): Promise<unknown> {
	const response = await agent.handle(`/xrpc/${method}`, {
		method: 'POST',
		...(body === undefined ? {} : { headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })
	});
	const text = await response.text();
	const parsed: unknown = text ? JSON.parse(text) : null;
	if (!response.ok) {
		const message = parsed && typeof parsed === 'object' && 'message' in parsed && typeof parsed.message === 'string' ? parsed.message : `${response.status}`;
		throw new Error(message);
	}
	return parsed;
}

/** the host emails the account a code */
export async function requestCode(agent: Agent): Promise<void> {
	await call(agent, 'com.atproto.identity.requestPlcOperationSignature');
}

/** signs the change with the emailed code and sends it to the PLC directory */
export async function applyLabelerChange(agent: Agent, code: string, fetcher: typeof fetch = fetch): Promise<void> {
	const change = labelerChange(await currentIdentity(LABELER.did, fetcher));
	const signed = await call(agent, 'com.atproto.identity.signPlcOperation', { token: code.trim(), ...change });
	const operation = signed && typeof signed === 'object' && 'operation' in signed ? signed.operation : null;
	if (!operation) throw new PlainError("the account host didn't sign the change.");
	await call(agent, 'com.atproto.identity.submitPlcOperation', { operation });
}
