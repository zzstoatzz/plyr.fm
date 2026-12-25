/** The server forgets a listener 45 s after its last beat, so one lost beat doesn't drop anyone. */
const beatMs = 20_000;

/**
 * Counts this player among a station's listeners until the returned function is called. The number shows on the radio
 * network that carries our stations. `session` is a random id for this run of the player; nothing says whose it is.
 */
export function countListener(coordinator: string, station: string, session: string): () => void {
	const beat = () => {
		// being counted is never worth an error: the next beat tries again
		fetch(`${coordinator}/v1/radio/${station}/listeners`, {
			method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ session }),
		}).catch(() => undefined);
	};
	beat();
	const beats = setInterval(beat, beatMs);
	return () => clearInterval(beats);
}
