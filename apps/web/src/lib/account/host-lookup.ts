import { PlainError } from '@plyr/next-core/plain-error';

/**
 * Finding where an account signs in takes a few small requests to servers we mostly don't run: who the handle is, the
 * account's DID document, and its host's OAuth metadata. The OAuth library puts no time limit on any of them, so one
 * that never answers left sign-in on "redirecting…" for good. The library sends them all through the `fetch` it is
 * given; this one limits them, asks again early, and asks pds.plyr.fm about a handle Bluesky doesn't answer for.
 */
const HANDLE_BACKUP = 'https://pds.plyr.fm';
const AGAIN_AFTER = 3_000;
const LOOKUP_LIMIT = 15_000;
// the sign-in request itself: sent once, and a busy host has taken 20 seconds to answer it
const REQUEST_LIMIT = 30_000;

/** A sign-in request that never got an answer, and which server it was for. */
export class LookupStalled extends PlainError {
	readonly host: string;
	constructor(host: string, account: boolean) {
		super(account ? "couldn't look up that account right now. try again in a minute." : `${host} isn't answering. try again in a minute.`);
		this.host = host;
	}
}

/** The stalled lookup behind a failure (the OAuth library wraps it in errors of its own), if that is what it was. */
export function lookupStalled(failure: unknown): LookupStalled | undefined {
	for (let cause = failure, depth = 0; cause instanceof Error && depth < 6; cause = cause.cause, depth++) {
		if (cause instanceof LookupStalled) return cause;
	}
	return undefined;
}

interface Plan { targets: URL[]; limit: number; account: boolean }

function planFor(url: URL, method: string): Plan | undefined {
	if (method === 'POST') return url.pathname.endsWith('/par') ? { targets: [url], limit: REQUEST_LIMIT, account: false } : undefined;
	if (method !== 'GET') return undefined;
	if (url.pathname === '/xrpc/com.atproto.identity.resolveHandle') {
		return { targets: [url, new URL(url.pathname + url.search, HANDLE_BACKUP)], limit: LOOKUP_LIMIT, account: true };
	}
	const account = url.host === 'plc.directory' || url.pathname === '/.well-known/did.json';
	if (account || /^\/(\.well-known\/oauth-|oauth-[a-z-]*client-metadata)/.test(url.pathname)) return { targets: [url, url], limit: LOOKUP_LIMIT, account };
	return undefined;
}

/** `baseFetch` with a time limit and a second try on the requests that find an account's host. Everything else passes through. */
export function lookupFetch(baseFetch: typeof fetch = (input, init) => fetch(input, init)): typeof fetch {
	return (input, init) => {
		const request = input instanceof Request ? input : undefined;
		const url = new URL(request?.url ?? String(input));
		const plan = planFor(url, (init?.method ?? request?.method ?? 'GET').toUpperCase());
		if (!plan) return baseFetch(input, init);
		const { targets, limit, account } = plan;
		const outer = init?.signal ?? request?.signal;
		return new Promise<Response>((resolve, reject) => {
			const open = new Set<AbortController>();
			let tried = 0, done = false, refusal: Response | undefined, failure: unknown, again: ReturnType<typeof setTimeout> | undefined;
			const settle = (finish: () => void) => {
				done = true;
				clearTimeout(again);
				clearTimeout(deadline);
				outer?.removeEventListener('abort', cancelled);
				finish();
				for (const other of open) other.abort();
			};
			const cancelled = () => settle(() => reject(outer?.reason));
			// a server that said no beats one that says nothing
			const giveUp = () => settle(() => refusal ? resolve(refusal) : reject(new LookupStalled(url.host, account)));
			let deadline = setTimeout(giveUp, limit);
			const next = () => {
				clearTimeout(again);
				if (done) return;
				const target = targets[tried];
				if (!target) { if (!open.size) settle(() => refusal ? resolve(refusal) : reject(failure)); return; }
				const attempt = new AbortController();
				tried++;
				open.add(attempt);
				if (targets.length > tried) again = setTimeout(next, AGAIN_AFTER);
				const elsewhere = target.host !== url.host;
				void baseFetch(elsewhere || !request ? target : request, { ...init, signal: attempt.signal }).then(async response => {
					// the whole answer has to arrive inside the limit, not only its headers
					await response.clone().arrayBuffer();
					open.delete(attempt);
					if (done) return;
					// another server may know a handle this one doesn't; a host's own answer about itself stands unless it is broken
					if (response.ok || (response.status < 500 && targets[0] === targets.at(-1))) return settle(() => resolve(response));
					refusal ??= response;
					// don't keep someone with a typo waiting for a second opinion
					clearTimeout(deadline);
					deadline = setTimeout(giveUp, AGAIN_AFTER);
					next();
				}).catch(error => { open.delete(attempt); failure ??= error; next(); });
			};
			if (outer?.aborted) return cancelled();
			outer?.addEventListener('abort', cancelled);
			next();
		});
	};
}
