import { sayFailure } from '@plyr/next-core/plain-error';
import { useEffect, useRef } from 'react';
import { keepPlayingSource } from '@plyr/next-core/keep-playing';
import { api } from '../api-client';
import { API_URL } from '../config';
import { useAuth } from '../auth';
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

  // until the account is restored its blocks aren't known: neither search nor play goes ahead without them
  const ready = auth.ready;
  useEffect(() => { if (ready) siriNative?.configure(API_URL, [...blocked]); }, [ready, blocked]);

  useEffect(() => {
    const native = siriNative;
    if (!native || !ready) return;
    const handled = new Set<string>();
    async function handle(raw: string | null) {
      let request;
      try { request = siriRequest(raw ? JSON.parse(raw) : null); } catch { return; }
      if (!request || handled.has(request.id)) return;
      handled.add(request.id);
      const { player, did, hiddenTags } = latest.current;
      try {
        const start = await siriPlay(api, request, {
          loaded: !!player.current && !player.live,
          keepPlaying: () => keepPlayingSource(api, { did: () => did ?? undefined, hiddenTags: () => hiddenTags, blocked: blockedSet })(undefined),
        });
        if ('resume' in start) player.setPlaying(true);
        else latest.current.player.play(start.track, start.queue, start.label);
        void native!.finish(request.id, null);
      } catch (error) {
        void native!.finish(request.id, error instanceof SiriRefusal ? error.message : sayFailure(error, 'plyr.fm couldn’t play that.'));
      }
    }
    const subscription = native.addListener('request', event => void handle(event.request));
    void native.pending().then(handle, () => undefined);
    return () => subscription.remove();
  }, [ready]);

  return null;
}
