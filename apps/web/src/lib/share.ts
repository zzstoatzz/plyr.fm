import { toast } from './toast.svelte';

/** Phones and tablets have a sheet full of people to send to; a computer's only gets in the way of copying. */
export const sharesWithSheet = () => typeof navigator.share === 'function' && matchMedia('(pointer: coarse)').matches;

/** Call it in the tap itself: Safari refuses once anything has been waited for. */
export async function copyText(text: string): Promise<boolean> {
	try { await navigator.clipboard.writeText(text); return true; }
	catch { return false; }
}

/** Send a link with the phone's own sheet, or copy it, and say so. */
export async function shareLink(title: string, path: string | URL, copied = 'link copied'): Promise<void> {
	const url = new URL(path, location.origin).href;
	if (sharesWithSheet()) {
		try {
			await navigator.share({ title, url });
			// the sheet says nothing itself, and doesn't tell copying from sending
			toast.success('link shared');
			return;
		} catch (error) {
			// someone changing their mind
			if (error instanceof DOMException && error.name === 'AbortError') return;
		}
	}
	if (await copyText(url)) toast.success(copied);
	else toast.error('couldn’t copy the link. copy the address instead.');
}
