import { useEffect } from 'react';
import { setAudioModeAsync, useAudioPlayer } from 'expo-audio';

/**
 * A player that keeps the app's audio session when a track ends or pauses. expo-audio otherwise gives the session up
 * 100ms after a track finishes, and iOS then suspends a locked phone before the queue can start the next track.
 */
export function useOutputPlayer(updateInterval?: number) {
  useEffect(() => { void setAudioModeAsync({ playsInSilentMode: true, shouldPlayInBackground: true, interruptionMode: 'doNotMix' }).catch(() => {}); }, []);
  return useAudioPlayer(null, { updateInterval, keepAudioSessionActive: true });
}
