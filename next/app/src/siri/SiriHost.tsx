import { useEffect, useRef } from 'react';
import { keepPlayingSource } from '@plyr/next-core/keep-playing';
import { api } from '../api-client';
import { API_URL } from '../config';
import { useAuth } from '../auth';
import { errorMessage } from '../CatalogPieces';
import { blockedSet, useBlocked } from '../moderation/blocking';
import { useAppPreferences } from '../preference-context';
import { usePlayback } from '../playback-context';
import { siriNative } from './native';
import { SiriRefusal, siriPlay, siriRequest } from './siri-request';

/** Plays what someone asks Siri for ("play … on plyr.fm"); the search and the asking happen natively. */
export function SiriHost() {
  const player = usePlayback();
  const auth = useAuth();
  const { preferences } = useAppPreferences();
  const blocked = useBlocked();
  const latest = useRef({ player, did: auth.did, hiddenTags: preferences.hiddenTags });
  latest.current = { player, did: auth.did, hiddenTags: preferences.hiddenTags };

  useEffect(() => { siriNative?.configure(API_URL, [...blocked]); }, [blocked]);

  useEffect(() => {
    const native = siriNative;
    if (!native) return;
    const handled = new Set<string>();
    async function handle(raw: string | null) {
      let request;
      try { request = siriRequest(raw ? JSON.parse(raw) : null); } catch { return; }
      if (!request || handled.has(request.id)) return;
      handled.add(request.id);
      const { player, did, hiddenTags } = latest.current;
      try {
        const start = await siriPlay(api, request, {
          paused: !!player.current && !player.isPlaying() && !player.live,
          keepPlaying: () => keepPlayingSource(api, { did: () => did ?? undefined, hiddenTags: () => hiddenTags, blocked: blockedSet })(undefined),
        });
        if ('resume' in start) player.setPlaying(true);
        else latest.current.player.play(start.track, start.queue, start.label);
        void native!.finish(request.id, null);
      } catch (error) {
        void native!.finish(request.id, error instanceof SiriRefusal ? error.message : `plyr.fm couldn’t play that: ${errorMessage(error)}`);
      }
    }
    const subscription = native.addListener('request', event => void handle(event.request));
    void native.pending().then(handle, () => undefined);
    return () => subscription.remove();
  }, []);

  return null;
}
