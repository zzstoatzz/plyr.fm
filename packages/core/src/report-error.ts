/** Surfaces a subscriber's error (the console, error tracking) without stopping the subscribers after it. */
export function reportError(error: unknown) {
	if (typeof globalThis.reportError === 'function') globalThis.reportError(error);
	// React Native has no reportError, and throwing instead would end the app
	else console.error(error);
}
