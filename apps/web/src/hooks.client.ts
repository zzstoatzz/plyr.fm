import type { HandleClientError } from '@sveltejs/kit';

// A deploy replaces every hashed chunk. A tab that loaded the page before it
// (or an edge that served the page a moment ahead of its chunks) then fails to
// import a route and shows "Internal Error". Loading the page again picks up
// the current build; the timestamp keeps a real outage from looping reloads.
const RELOADED_AT = 'plyr:stale-build-reload';

const staleBuild = (error: unknown) =>
	/dynamically imported module|importing a module script failed|module script/i.test(error instanceof Error ? error.message : String(error));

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

export const handleError: HandleClientError = ({ error, event }) => {
	// a failed navigation goes to the page that was asked for, on the current build
	if (staleBuild(error)) reloadOnce(event.url.href);
};
