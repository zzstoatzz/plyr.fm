const APP_FILES = '/_app/immutable/';

/** A route's script didn't load. Each browser words it differently; Safari's last one is for a page answered in its place. */
export const staleBuild = (error: unknown) =>
	/dynamically imported module|importing a module script failed|module script|valid javascript mime type|unable to preload css/i.test(error instanceof Error ? error.message : String(error));

/**
 * A page that reached the edge before its scripts can get HTML in their place, and the browser keeps
 * that answer for hours, so loading again fails the same way. Asks again for each script that is kept as something else.
 */
export async function refetchBadScripts(urls: string[], get: typeof fetch = fetch): Promise<void> {
	const scripts = [...new Set(urls)].filter(url => { const { pathname } = new URL(url); return pathname.startsWith(APP_FILES) && pathname.endsWith('.js'); });
	const signal = AbortSignal.timeout(5_000);
	await Promise.all(scripts.map(async url => {
		try {
			const kept = await get(url, { cache: 'force-cache', signal });
			if (!kept.ok || !kept.headers.get('content-type')?.includes('javascript')) await get(url, { cache: 'reload', signal });
		} catch { /* the reload asks for it anyway */ }
	}));
}
