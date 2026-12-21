// Live checks that need sound press a track anyone can hear: a shelf can lead with a gated release or a closed track.

/** titles of the newest closed tracks (a space or a legacy gate), up to 300 */
export async function closedTrackTitles() {
	const titles = new Set();
	let cursor;
	for (let page = 0; page < 3; page += 1) {
		const response = await fetch('https://api.plyr.fm/xrpc/fm.plyr.unspecced.listTracks?' + new URLSearchParams({ limit: '100', ...(cursor ? { cursor } : {}) }));
		const body = await response.json();
		for (const track of body.data ?? []) if (track.access?.space_uri || track.access?.gate) titles.add(track.metadata.title);
		cursor = body.has_more ? body.next_cursor : undefined;
		if (!cursor) break;
	}
	return titles;
}

/** the first visible play control in `controls` (aria-label "Play <title>") whose track isn't closed */
export async function firstOpenPlay(controls, closed) {
	await controls.first().waitFor();
	for (const control of await controls.all()) {
		const title = (await control.getAttribute('aria-label'))?.replace(/^Play /, '');
		if (title && !closed.has(title) && await control.isVisible()) return { control, title };
	}
	throw new Error('no open track to press');
}
