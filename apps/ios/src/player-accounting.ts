import type { AudioPlayer, AudioStatus } from 'expo-audio';
import type { Track } from '@plyr/next-core/api';
import { ListeningSession, type Listen, type QualifiedPlay } from '@plyr/next-core/listening-session';

type Player = Pick<AudioPlayer, 'currentTime' | 'duration' | 'loop' | 'playing' | 'isLoaded' | 'seekTo'> & {
  addListener(event: 'playbackStatusUpdate', listener: (status: AudioStatus) => void): { remove(): void };
};

export interface Listener {
  /** the play counted: listened long enough */
  qualified(play: QualifiedPlay): void;
  /** every status while the track is loaded, for "now playing" */
  observed(playing: boolean, positionSeconds: number): void;
}

/** Counts one player's plays. The queue and the radio each own one; neither knows the other exists. */
export function createPlayerAccounting(player: Player, uuid: () => string) {
  const session = new ListeningSession();
  let token: number | undefined;
  let subscription: { remove(): void } | undefined;
  let source: { trackId: string; duration?: number | null } | undefined;
  let previous = 0;
  let seeking = false;
  let seekGeneration = 0;

  function stop() {
    seekGeneration++;
    seeking = false;
    subscription?.remove();
    subscription = undefined;
    session.stop();
    token = undefined;
    source = undefined;
  }

  function begin(track: Track, listener: Listener) {
    stop();
    const trackId = track.id, duration = track.metadata.duration_seconds;
    source = { trackId, duration };
    token = session.begin(trackId, uuid(), duration ?? undefined);
    previous = 0;
    subscription = player.addListener('playbackStatusUpdate', (status) => {
      if (token === undefined || !source) return;
      const position = player.currentTime;
      listener.observed(status.playing, position);
      const duration = player.duration || source.duration || 0;
      const boundary = Math.min(1, duration / 4);
      if (!seeking && player.loop && duration > 0 && position < previous && previous >= duration - boundary && position < boundary) {
        token = session.begin(source.trackId, uuid(), duration);
      }
      previous = position;
      const qualified = session.observe(token, {
        positionSeconds: position,
        durationSeconds: duration,
        playing: player.playing && player.isLoaded && !status.error && !status.didJustFinish && !status.isLive,
        buffering: status.isBuffering,
        monotonicMs: performance.now(),
        playbackRate: status.playbackRate,
      });
      if (qualified) listener.qualified(qualified);
    });
  }

  async function seekTo(position: number) {
    const current = token;
    if (current !== undefined) session.discontinue(current);
    const request = ++seekGeneration;
    seeking = true;
    try {
      // Exact, not the nearest cheap point: AVPlayer's default tolerance can land well short of the target,
      // which reads as the previous chapter, comment or scrubber spot. Android ignores the tolerances.
      await player.seekTo(position, 0, 0);
    } finally {
      if (request === seekGeneration) {
        seeking = false;
        previous = player.currentTime;
        if (current !== undefined && current === token) session.settle(current);
      }
    }
  }

  return { begin, stop, seekTo, listen: () => session.listen, carry: (listen: Listen) => session.carry(listen) };
}
