import { toast } from './toast.svelte';

/** Share a link with the device's own sheet, or copy it where there isn't one or it won't open, and say so. */
export async function shareLink(title: string, path: string | URL, copied = 'link copied'): Promise<void> {
	const url = new URL(path, location.origin).href;
	if (navigator.share) {
		try {
			await navigator.share({ title, url });
			return;
		} catch (error) {
			// someone changing their mind
			if (error instanceof DOMException && error.name === 'AbortError') return;
		}
	}
	try {
		await navigator.clipboard.writeText(url);
		toast.success(copied);
	} catch { toast.error('couldn’t copy the link. copy the address instead.'); }
}
