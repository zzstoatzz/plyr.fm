import type { AudioPlayer } from 'expo-audio';
import { randomUUID } from 'expo-crypto';
import { useEffect, useMemo, useRef } from 'react';
import { AppState } from 'react-native';
import type { Track } from '@plyr/next-core/api';
import { getAuth } from './auth-state';
import { playOutbox } from './play-reporting';
import { createPlayerAccounting } from './player-accounting';
import { useAppPreferences } from './preference-context';
import { scrobble, showNowPlaying } from './teal';

/** A player's plays: counted, and for whoever turned on teal.fm, logged and shown as now playing. The queue and the radio both go through here. */
export function usePlayerAccounting(player: AudioPlayer) {
  const { confirmScrobblingConsent } = useAppPreferences();
  const consent = useRef(confirmScrobblingConsent);
  consent.current = confirmScrobblingConsent;
  const accounting = useMemo(() => {
    const counted = createPlayerAccounting(player, randomUUID);
    const confirm: typeof consent.current = did => consent.current(did);
    function stop() {
      counted.stop();
      showNowPlaying(player, null, false, 0, getAuth().did, confirm);
    }
    /** `shares` false still counts the play but keeps it off teal.fm, e.g. audio that couldn't be heard without access. */
    function begin(track: Track, shares = true) {
      stop();
      const did = getAuth().did;
      counted.begin(track, {
        observed: (playing, position) => showNowPlaying(player, shares ? track : null, playing, position, did, confirm),
        qualified: play => {
          console.info('[plays] qualified', { track: play.trackId, occurrence: play.occurrenceId });
          playOutbox().enqueue(play);
          if (shares) void scrobble(track, play, did, confirm);
        },
      });
    }
    return { begin, stop, seekTo: counted.seekTo, listen: counted.listen, carry: counted.carry };
  }, [player]);

  useEffect(() => {
    const outbox = playOutbox();
    outbox.retry();
    const active = AppState.addEventListener('change', state => { if (state === 'active') outbox.retry(); });
    return () => {
      active.remove();
      accounting.stop();
    };
  }, [accounting]);
  return accounting;
}
