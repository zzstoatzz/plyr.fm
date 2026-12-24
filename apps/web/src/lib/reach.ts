/** Whether plyr.fm answers right now. A connected network that goes nowhere counts as no. */
export async function reachable(): Promise<boolean> {
	if (!navigator.onLine) return false;
	try {
		await fetch('/', { method: 'HEAD', cache: 'no-store', signal: AbortSignal.timeout(5_000) });
		return true;
	} catch {
		return false;
	}
}
