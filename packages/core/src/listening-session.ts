export interface PlayId {
	trackId: string;
	occurrenceId: string;
}

export interface QualifiedPlay extends PlayId {
	startedAtMs: number;
	/** part of it was heard on another device or before a reload, which may have reported it already */
	carried?: true;
}

/** One play of a track, as the account queue passes it between devices. */
export interface Listen {
	id: string;
	startedAtMs: number;
	heardMs: number;
}

const MAX_HEARD_MS = 24 * 60 * 60 * 1000;

export function isListen(value: unknown): value is Listen {
	if (typeof value !== 'object' || value === null || !('id' in value) || !('startedAtMs' in value) || !('heardMs' in value)) return false;
	return typeof value.id === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(value.id)
		&& Number.isSafeInteger(value.startedAtMs) && (value.startedAtMs as number) >= 0
		&& Number.isSafeInteger(value.heardMs) && (value.heardMs as number) >= 0;
}

export interface ListeningObservation {
	positionSeconds: number;
	durationSeconds?: number | null;
	playing: boolean;
	buffering: boolean;
	monotonicMs: number;
	playbackRate?: number;
}

interface Occurrence extends QualifiedPlay {
	token: number;
	durationSeconds: number | null;
	listenedSeconds: number;
	qualified: boolean;
	suspended: boolean;
	previous: ListeningObservation | null;
}

function positive(value: number | null | undefined): value is number {
	return value !== undefined && value !== null && Number.isFinite(value) && value > 0;
}

export class ListeningSession {
	private sequence = 0;
	private current: Occurrence | null = null;

	begin(trackId: string, occurrenceId: string, durationSeconds?: number | null): number {
		const token = ++this.sequence;
		this.current = {
			trackId, occurrenceId, token, startedAtMs: Date.now(),
			durationSeconds: positive(durationSeconds) ? durationSeconds : null,
			listenedSeconds: 0, qualified: false, suspended: false, previous: null
		};
		return token;
	}

	/** Go on with a play another device began: same id, and the time heard there counts here. */
	carry(listen: Listen): void {
		const current = this.current;
		if (!current) return;
		const heard = listen.heardMs / 1000;
		if (current.occurrenceId === listen.id) {
			current.listenedSeconds = Math.max(current.listenedSeconds, heard);
			return;
		}
		// it may be reported twice, once from each device: the id makes the second one a no-op,
		// while skipping it here would lose the play when the first device could not report it
		Object.assign(current, { occurrenceId: listen.id, startedAtMs: listen.startedAtMs, listenedSeconds: heard, qualified: false, carried: true });
	}

	get listen(): Listen | undefined {
		const current = this.current;
		return current ? { id: current.occurrenceId, startedAtMs: current.startedAtMs, heardMs: Math.min(MAX_HEARD_MS, Math.round(current.listenedSeconds * 1000)) } : undefined;
	}

	discontinue(token: number): void {
		if (this.current?.token !== token) return;
		this.current.previous = null;
		this.current.suspended = true;
	}

	settle(token: number): void {
		if (this.current?.token !== token) return;
		this.current.previous = null;
		this.current.suspended = false;
	}

	stop(): void {
		this.sequence++;
		this.current = null;
	}

	observe(token: number, observation: ListeningObservation): QualifiedPlay | null {
		const current = this.current;
		if (!current || current.token !== token || current.suspended) return null;
		if (!Number.isFinite(observation.positionSeconds) || observation.positionSeconds < 0 ||
			!Number.isFinite(observation.monotonicMs)) {
			current.previous = null;
			return null;
		}
		if (positive(observation.durationSeconds)) current.durationSeconds = observation.durationSeconds;
		const previous = current.previous;
		current.previous = observation;
		let advanced = false;
		if (previous && previous.playing && !previous.buffering) {
			const elapsed = (observation.monotonicMs - previous.monotonicMs) / 1000;
			const progress = observation.positionSeconds - previous.positionSeconds;
			const rate = positive(observation.playbackRate) ? observation.playbackRate : 1;
			if (elapsed > 0 && progress > 0 && progress <= elapsed * rate + 0.25) {
				current.listenedSeconds += Math.min(progress / rate, elapsed);
				advanced = true;
			}
		}
		if (current.qualified || !advanced) return null;
		const threshold = current.durationSeconds === null ? 30 : Math.min(30, current.durationSeconds / 2);
		if (current.listenedSeconds < threshold) return null;
		current.qualified = true;
		return { trackId: current.trackId, occurrenceId: current.occurrenceId, startedAtMs: current.startedAtMs, ...(current.carried ? { carried: true } : {}) };
	}

	get listenedSeconds(): number {
		return this.current?.listenedSeconds ?? 0;
	}
}
