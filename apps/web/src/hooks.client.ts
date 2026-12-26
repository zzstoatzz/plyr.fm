import type { HandleClientError } from '@sveltejs/kit';
import { OFFLINE } from '@plyr/next-core/plain-error';
import { reachable } from '$lib/reach';
import { refetchBadScripts, staleBuild } from '$lib/stale-build';

// A deploy replaces every hashed chunk. A tab that loaded the page before it
// (or an edge that served the page a moment ahead of its chunks) then fails to
// import a route and shows "Internal Error". Loading the page again picks up
// the current build; the timestamp keeps a real outage from looping reloads.
const RELOADED_AT = 'plyr:stale-build-reload';

function reloadOnce(href: string): boolean {
	try {
		if (Date.now() - Number(sessionStorage.getItem(RELOADED_AT)) < 30_000) return false;
		sessionStorage.setItem(RELOADED_AT, String(Date.now()));
	} catch {
		return false;
	}
	location.assign(href);
	return true;
}

export const handleError: HandleClientError = async ({ error, event, status, message }) => {
	if (staleBuild(error)) {
		// no connection fails the same way, and loading the page again would swap the app, and what's playing, for the browser's own error
		if (!(await reachable())) return { message: OFFLINE, offline: true };
		const loaded = [...document.querySelectorAll<HTMLLinkElement>('link[rel="modulepreload"]')].map(link => link.href);
		await refetchBadScripts([...loaded, ...performance.getEntriesByType('resource').map(entry => entry.name)]);
		// a failed navigation goes to the page that was asked for, on the current build
		reloadOnce(event.url.href);
	}
	return { message: status === 404 ? message : "plyr.fm couldn't load this page." };
};
