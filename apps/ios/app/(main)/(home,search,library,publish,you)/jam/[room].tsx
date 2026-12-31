import { NEW_JAMS_RECORD } from '@plyr/next-core/jam-records';
import { sayFailure } from '@plyr/next-core/plain-error';
import { JamAccessDenied, JamNotStarted } from '@plyr/next-core/jam-space';
import { JamEnded, listening, type JamPeople } from '@plyr/next-core/jam-connection';
import type { Track } from '@plyr/next-core/api';
import { jamRoomPath } from '@plyr/next-core/site-paths';
import { useCallback, useEffect, useState } from 'react';
import { AppState, Pressable, View } from 'react-native';
import { router, useFocusEffect, useLocalSearchParams, useNavigation } from 'expo-router';
import { useFaces } from '../../../../src/account/faces';
import { api } from '../../../../src/api-client';
import { login, useAuth } from '../../../../src/auth';
import { useAppearance } from '../../../../src/appearance';
import { getAuth, type Did } from '../../../../src/auth-state';
import { Action, Copy, Page } from '../../../../src/controls';
import { Pill } from '../../../../src/HeroPieces';
import { JamInvite } from '../../../../src/jam/JamInvite';
import { JamLive } from '../../../../src/jam/JamLive';
import { enterJam, jamDoor } from '../../../../src/jam/session';
import { usePlayback } from '../../../../src/playback';
import { Text } from '../../../../src/Text';

interface Door { here?: JamPeople; now?: Track; over?: boolean; uninvited?: boolean; /** the jam its host started instead */ moved?: string }

/** Who's there and what's on, asked again every so often while someone let in decides whether to join. */
function useDoor(host: Did, key: string, asking: boolean, mine: boolean) {
  const { agent } = useAuth();
  const [door, setDoor] = useState<Door>({});
  useFocusEffect(useCallback(() => {
    setDoor({});
    if (!asking || !agent) return;
    let left = false;
    let track: Track | undefined;
    const look = async () => {
      if (AppState.currentState !== 'active') return;
      try {
        const seen = await jamDoor({ host, key });
        if (seen.track !== track?.id) track = seen.track ? await api.track(seen.track).catch(() => undefined) : undefined;
        if (!left) setDoor({ here: seen.here, now: track });
      } catch (error) {
        // anything else: the page still says whose jam it is, and joining says what's wrong
        if (left) return;
        if (error instanceof JamEnded) setDoor({ over: true, moved: error.moved });
        else if (error instanceof JamNotStarted && !mine) setDoor({ over: true });
        else if (error instanceof JamAccessDenied) setDoor({ uninvited: true });
      }
    };
    void look();
    const timer = setInterval(() => void look(), 15_000);
    const back = AppState.addEventListener('change', state => { if (state === 'active') void look(); });
    return () => { left = true; clearInterval(timer); back.remove(); };
  }, [host, key, asking, agent, mine]));
  return door;
}

export default function JamRoom() {
  const { room } = useLocalSearchParams<{ room: string }>();
  const auth = useAuth();
  const theme = useAppearance();
  const player = usePlayback();
  const [host, key] = (room ?? '').split('~') as [Did, string | undefined];
  const joined = !!player.jam && player.jam.host === host && player.jam.key === key;
  const mine = host === auth.did;
  const allowed = auth.jamSpace && (auth.jamRecords || !NEW_JAMS_RECORD);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const path = jamRoomPath(host, key ?? '');
  const { here, now, over = false, uninvited, moved } = useDoor(host, key ?? '', !!key && !!auth.did && !!auth.jamSpace && !joined, mine);
  // a host has one jam: the link to an old one leads to it, and this page goes along when the host starts another
  const navigation = useNavigation();
  const current = player.jam?.host === host ? player.jam.key : moved;
  useEffect(() => { if (key && current && current !== key) navigation.setParams({ room: `${host}~${current}` } as never); }, [navigation, host, key, current]);
  const name = useFaces(key ? [host] : [])[host]?.name;

  async function run(action: () => unknown, failed: string) {
    if (busy) return;
    setBusy(true); setError('');
    try { await action(); }
    catch (failure) { setError(sayFailure(failure, failed)); }
    finally { setBusy(false); }
  }

  if (!key) return <Page>
    <Copy>this jam link doesn’t work. ask whoever sent it for a new one.</Copy>
    <Action label="go home" href="/" />
  </Page>;
  if (joined) return <JamLive jam={player.jam!} path={path} />;
  const line = over ? 'the music stopped and everyone went home.'
    : auth.ready && auth.did && !allowed ? auth.jamSpace ? 'let plyr.fm save the songs you add, so everyone sees who picked them.' : 'let plyr.fm join jams with this account first.'
    : uninvited ? `this account isn’t invited yet. ask ${name ?? 'the host'} to let you in.`
    : !here ? 'listen along together on plyr.fm'
    : listening(here) > 1 ? `${listening(here)} people are listening together`
    : listening(here) === 1 ? 'come and listen along' : 'nobody’s in here right now.';
  const [label, press] = over ? [name ? `see ${name}’s page` : 'see the host’s page', () => router.push(`/u/${encodeURIComponent(host)}`)]
    : !auth.ready ? ['checking sign-in…', () => {}]
    : !auth.did ? ['sign in to join', () => router.push({ pathname: '/login', params: { return_to: path } })]
    : !allowed ? ['allow jams', () => void run(async () => { await login(auth.did!, false, path); if (!mine && getAuth().jamSpace && (getAuth().jamRecords || !NEW_JAMS_RECORD)) enterJam(player, { host, key }); }, 'couldn’t open sign-in. try again.')]
    : [busy ? 'joining…' : mine ? 'back to your jam' : uninvited ? 'check again' : 'join', () => void run(() => enterJam(player, { host, key }), 'couldn’t join the jam. try again.')];
  return <JamInvite host={host} mine={mine} here={here} now={now} over={over} line={line}>
    <View style={{ flexDirection: 'row' }}><Pill primary={!over && !uninvited} icon={null} label={label} accessibilityLabel={label} onPress={press} /></View>
    {!over && !allowed && auth.jamSpace && !mine && <Pressable accessibilityRole="button" disabled={busy} onPress={() => void run(() => enterJam(player, { host, key }), 'couldn’t join the jam. try again.')} style={{ minHeight: 44, justifyContent: 'center', alignSelf: 'center' }}>
      <Text style={{ color: theme.muted, fontSize: 15 * theme.scale }}>just listen</Text>
    </Pressable>}
    {!!error && <Copy live center>{error}</Copy>}
  </JamInvite>;
}
