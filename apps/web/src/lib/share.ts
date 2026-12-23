/**
 * Share a link with the device's own sheet, or copy it where there isn't one or it won't open.
 * `closed` is someone changing their mind, so say nothing.
 */
export async function shareLink(title: string, path: string | URL): Promise<'shared' | 'copied' | 'closed' | 'failed'> {
	const url = new URL(path, location.origin).href;
	if (navigator.share) {
		try {
			await navigator.share({ title, url });
			return 'shared';
		} catch (error) {
			if (error instanceof DOMException && error.name === 'AbortError') return 'closed';
		}
	}
	try {
		await navigator.clipboard.writeText(url);
		return 'copied';
	} catch { return 'failed'; }
}
