/** A sleep timer is off until the listener sets one, and pauses playback once, then turns itself off. */
export type SleepTimer =
  | { kind: 'off' }
  | { kind: 'at'; deadline: number }
  /** Pauses when the track that was playing when it was set finishes. */
  | { kind: 'track'; trackId: string };

export type SleepChoice = { label: string; minutes: number } | { label: string; minutes: 'track' };

export const SLEEP_OFF: SleepTimer = { kind: 'off' };

export const sleepChoices: readonly SleepChoice[] = [
  { label: '15 minutes', minutes: 15 },
  { label: '30 minutes', minutes: 30 },
  { label: '45 minutes', minutes: 45 },
  { label: '1 hour', minutes: 60 },
  { label: 'end of this track', minutes: 'track' },
];

export function setSleepTimer(choice: SleepChoice, now: number, trackId: string | undefined): SleepTimer {
  if (choice.minutes !== 'track') return { kind: 'at', deadline: now + choice.minutes * 60_000 };
  return trackId ? { kind: 'track', trackId } : SLEEP_OFF;
}

/** Status ticks arrive every quarter to half second, so the end-of-track pause lands just before the queue advances. */
const TRACK_END_SECONDS = 0.6;

export type SleepPlayback = {
  now: number; trackId: string | undefined; currentTime: number; duration: number; playing: boolean;
  /** Where the last check saw the playhead, to catch a repeated track starting over. */
  previousTime?: number;
  /** The player itself pauses when the track finishes (the queue does); the timer only has to notice it stopped. */
  endHandled?: boolean;
};

/**
 * Whether the timer is due. A track timer is also due once another track has started or the same one has looped,
 * so a reported length that overshoots the audio can't let it play on.
 */
export function sleepDue(timer: SleepTimer, playback: SleepPlayback): boolean {
  if (timer.kind === 'off') return false;
  if (timer.kind === 'at') return playback.now >= timer.deadline;
  if (playback.trackId !== timer.trackId) return true;
  const { currentTime, duration, previousTime } = playback;
  if (duration <= 0) return false;
  if (previousTime !== undefined && previousTime >= duration - 3 && currentTime < 1) return true;
  return currentTime >= duration - TRACK_END_SECONDS && (!playback.endHandled || !playback.playing);
}

/** Short text beside the button: whole minutes left, rounded up. The end-of-track timer shows only the filled moon. */
export function sleepRemaining(timer: SleepTimer, now: number): string | undefined {
  if (timer.kind === 'off') return undefined;
  if (timer.kind === 'track') return undefined;
  const minutes = Math.max(1, Math.ceil((timer.deadline - now) / 60_000));
  return minutes >= 60 ? `${Math.floor(minutes / 60)}h${minutes % 60 ? ` ${minutes % 60}m` : ''}` : `${minutes}m`;
}

/** The button's name for screen readers. */
export function sleepLabel(timer: SleepTimer, now: number): string {
  if (timer.kind === 'off') return 'Sleep timer, off';
  if (timer.kind === 'track') return 'Sleep timer, pausing at the end of this track';
  const minutes = Math.max(1, Math.ceil((timer.deadline - now) / 60_000));
  return `Sleep timer, ${minutes} ${minutes === 1 ? 'minute' : 'minutes'} left`;
}
