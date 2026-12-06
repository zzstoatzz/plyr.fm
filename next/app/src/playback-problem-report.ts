import { Platform } from 'react-native';
import Constants from 'expo-constants';
import * as Updates from 'expo-updates';
import type { PlaybackProblemReport, Track } from '@plyr/next-core/api';
import { playbackEvents, playbackTrail, urlHost } from '@plyr/next-core/playback-diagnostics';
import { api } from './api-client';

/** Sends a failed play of a public track, with the device's recent playback events, to the appview's logs; private tracks stay on the device. */
export function reportPlaybackProblem(track: Track, stage: PlaybackProblemReport['stage'], error: string, audio: { url?: string | null; media?: string | null } = {}) {
  void api.reportPlaybackProblem(track.record.uri, {
    stage,
    error,
    host: urlHost(audio.url),
    media: audio.media ?? null,
    platform: `${Platform.OS} ${Platform.Version}`,
    version: Constants.expoConfig?.version ?? 'unknown',
    build: Updates.updateId ?? 'embedded',
    trail: playbackTrail(playbackEvents()),
  });
}
