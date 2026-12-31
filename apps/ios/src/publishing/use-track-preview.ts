import { useCallback, useEffect, useReducer, useRef, useState } from 'react';
import { useAudioPlayerStatus, useAudioSampleListener } from 'expo-audio';
import { useOutputPlayer } from '../audio-output';
import { usePlayback } from '../playback';

/** How many bars a preview's waveform has across the whole file. */
export const previewBars = 56;

/**
 * Plays one file at a time before it is uploaded, or an earlier version of a track, so a person can tell recordings apart. Each file's waveform fills
 * in from the live audio as it plays (there is no way to read the whole shape without decoding it first), and
 * stays for that file once heard. Starting a preview pauses whatever the app is playing.
 */
export function useTrackPreview() {
  const player = useOutputPlayer(250);
  const status = useAudioPlayerStatus(player);
  const playback = usePlayback();
  const [current, setCurrent] = useState<string>();
  const key = useRef<string | undefined>(undefined);
  const waves = useRef(new Map<string, number[]>());
  const drawn = useRef(0);
  const [, redraw] = useReducer((count: number) => count + 1, 0);

  useAudioSampleListener(player, sample => {
    const playing = key.current, duration = player.duration;
    const frames = sample.channels[0]?.frames;
    if (!playing || !duration || !frames?.length) return;
    let sum = 0;
    for (const frame of frames) sum += frame * frame;
    // voice memos sit low: a third of full scale already reads as a loud bar
    const level = Math.min(1, Math.sqrt(sum / frames.length) * 3);
    // the iOS tap always reports timestamp 0, so place the sample by the play position
    const bar = Math.min(previewBars - 1, Math.max(0, Math.floor(player.currentTime / duration * previewBars)));
    const bars = waves.current.get(playing) ?? new Array<number>(previewBars).fill(0);
    if (level <= bars[bar]) return;
    bars[bar] = level;
    waves.current.set(playing, bars);
    const now = Date.now();
    if (now - drawn.current > 80) { drawn.current = now; redraw(); }
  });

  useEffect(() => () => { key.current = undefined; }, []);

  function toggle(id: string, uri: string | undefined) {
    if (!uri) return;
    if (key.current === id) {
      if (status.playing) { player.pause(); return; }
      if (status.duration && status.currentTime >= status.duration - 0.05) void player.seekTo(0);
      player.play();
      return;
    }
    if (playback.isPlaying()) playback.pauseLocal();
    key.current = id;
    player.replace({ uri });
    setCurrent(id);
    player.play();
  }

  const stop = useCallback(() => {
    player.pause();
    key.current = undefined;
    setCurrent(undefined);
  }, [player]);

  return {
    current,
    playing: !!current && status.playing,
    time: current ? status.currentTime : 0,
    duration: current ? status.duration : 0,
    error: current ? status.error : null,
    wave: (id: string) => waves.current.get(id),
    toggle,
    stop
  };
}
