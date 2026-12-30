import { useCallback, useEffect, useState } from 'react';
import { Pressable, ScrollView, StyleSheet, View, useWindowDimensions } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { Link, router, useFocusEffect } from 'expo-router';
import { trackArtwork } from '@plyr/next-core/artwork';
import { peopleShown } from '@plyr/next-core/jam-arrivals';
import { whoCanJoin } from '@plyr/next-core/jam-hosting';
import { JAM_NEEDS } from '@plyr/next-core/jam-records';
import { sayFailure } from '@plyr/next-core/plain-error';
import type { ActiveJam } from '@plyr/next-core/jam-playback';
import { useFaces } from '../account/faces';
import { useAppearance } from '../appearance';
import { signInCancelled, useAuth } from '../auth';
import { Cover, artistName } from '../CatalogPieces';
import { HeroBackdrop, Pill, Round } from '../HeroPieces';
import { LinkSimple, Play, Plus, UpNext, UsersPlus } from '../icons';
import { usePlayback } from '../playback';
import { shareLink } from '../ShareLink';
import { Text } from '../Text';
import { stacked } from '../stacked';
import { toast } from '../toast';
import { seenArrived } from './arrivals';
import { JamFaces } from './JamFaces';
import { JamSheet } from './JamSheet';
import { meetNeed, useHostedJam } from './session';

/** The jam you're in: the people fill it, the queue is one line at the bottom. */
export function JamLive({ jam, path }: { jam: ActiveJam; path: string }) {
  const theme = useAppearance();
  const player = usePlayback();
  const { did, jamRecords } = useAuth();
  const needs = jam.needs === 'permission' && jamRecords ? undefined : jam.needs;
  const { width, height } = useWindowDimensions();
  const hosting = jam.host === did;
  const mine = useHostedJam(hosting ? jam : undefined);
  const faces = useFaces(hosting ? [] : [jam.host]);
  const [inviting, setInviting] = useState(false);
  const [room, setRoom] = useState(0);
  const [words, setWords] = useState(0);
  useEffect(seenArrived, []);
  // a tab left behind keeps its pages: only the one being looked at shows an arrival by itself
  useFocusEffect(useCallback(() => peopleShown.mount(), []));
  const crowd = jam.here && jam.here.count > 1 ? jam.here : undefined;
  const now = player.current;
  const next = player.queue[player.index + 1];
  const status = jam.error ?? (jam.phase === 'reconnecting' ? 'reconnecting…' : !jam.state ? hosting ? 'starting the jam…' : 'joining the jam…'
    : mine ? whoCanJoin(mine) : `${faces[jam.host]?.name ?? 'the host'} is hosting`);
  const quiet = { color: theme.muted, fontFamily: theme.fontFamily, fontSize: 14 * theme.scale };
  const cover = Math.max(SMALLEST_COVER, Math.min(width - 72, room - words - GAP));
  return <View style={{ flex: 1, backgroundColor: theme.background }}>
    <HeroBackdrop uri={now && trackArtwork(now)} height={height * 0.7} />
    <SafeAreaView edges={['bottom']} style={{ flex: 1 }}>
      {/* only large text ever scrolls */}
      <ScrollView alwaysBounceVertical={false} contentContainerStyle={styles.page}>
        <View style={theme.large ? styles.stacked : styles.header}>
          <View style={{ flexGrow: 1, flexShrink: 1 }}>
            <Text accessibilityRole="header" style={{ color: theme.text, fontFamily: theme.fontFamily, fontSize: 24 * theme.scale, fontWeight: '800', letterSpacing: -0.5 }}>jam</Text>
            <Text accessibilityLiveRegion="polite" numberOfLines={2} style={quiet}>{status}</Text>
          </View>
          <Pressable accessibilityRole="button" onPress={() => player.leaveJam()} style={styles.leave}><Text style={[quiet, { fontSize: 15 * theme.scale }]}>leave jam</Text></Pressable>
        </View>
        <View style={{ flex: 1, minHeight: crowd ? 260 : SMALLEST_COVER + words + GAP }} onLayout={event => setRoom(event.nativeEvent.layout.height)}>
          {/* faces even when the host picked marbles, which only the web draws so far */}
          {crowd ? <JamFaces here={crowd} me={did} host={jam.host} /> : now && room > 0 && <View style={styles.solo}>
            {words > 0 && <Link href={`/track/${encodeURIComponent(now.id)}`} asChild><Pressable accessibilityRole="link" accessibilityLabel={now.metadata.title}><Cover uri={trackArtwork(now)} size={cover} radius={16} /></Pressable></Link>}
            <View onLayout={event => setWords(Math.ceil(event.nativeEvent.layout.height))} style={styles.words}>
              <Text numberOfLines={1} style={{ color: theme.text, fontFamily: theme.fontFamily, fontSize: 22 * theme.scale, fontWeight: '800', letterSpacing: -0.4, textAlign: 'center' }}>{now.metadata.title}</Text>
              <Text numberOfLines={1} style={quiet}>{artistName(now)}</Text>
              <Text style={[quiet, { textAlign: 'center' }]}>{jam.here ? 'nobody else is here yet.' : ' '}</Text>
            </View>
          </View>}
        </View>
        {jam.state?.playing && !jam.pausing && !player.status.playing && !player.loading && <View style={{ flexDirection: 'row' }}>
          <Pill primary icon={<Play size={18} flat color={theme.onAccent} fill={theme.onAccent} />} label="play on this device" accessibilityLabel="play audio on this device" onPress={() => player.jamCommand({ action: 'play' })} /></View>}
        {needs && <View style={styles.needs}>
          <Text style={[quiet, { textAlign: 'center' }]}>{JAM_NEEDS[needs].words}</Text>
          <View style={{ flexDirection: 'row' }}><Pill primary icon={null} label={JAM_NEEDS[needs].action} accessibilityLabel={JAM_NEEDS[needs].action} onPress={() => void meetNeed(needs).catch(failure => { if (!signInCancelled(failure)) toast.error(sayFailure(failure, needs === 'update' ? 'couldn’t update. try again.' : 'couldn’t open sign-in. try again.')); })} /></View>
        </View>}
        {(next || !needs || hosting) && <View style={[styles.row, theme.large && { flexWrap: 'wrap' }]}>
          <Pressable accessibilityRole="button" accessibilityLabel={next ? `Up next: ${next.metadata.title}. Open the jam’s queue` : 'Nothing up next. Open the jam’s queue'} onPress={() => router.push('/queue')} style={[styles.next, theme.large && stacked.line]}>
            {next ? <Cover uri={trackArtwork(next)} size={42} radius={8} /> : <View style={[styles.plus, { backgroundColor: theme.raised }]}><Plus size={20} color={theme.text} /></View>}
            <View style={{ flex: 1 }}>
              <Text style={[quiet, { fontSize: 12 * theme.scale }]}>{next ? 'up next' : 'nothing up next'}</Text>
              <Text numberOfLines={1} style={{ color: theme.text, fontFamily: theme.fontFamily, fontSize: 15 * theme.scale, fontWeight: '600' }}>{next?.metadata.title ?? 'add songs'}</Text>
            </View>
          </Pressable>
          <Round label="the jam’s queue" href="/queue"><UpNext size={21} color={theme.text} /></Round>
          {hosting && crowd && <Round label="invite" onPress={() => setInviting(true)}><UsersPlus size={21} color={theme.text} /></Round>}
        </View>}
        {hosting && !crowd && <View style={[styles.row, theme.large && { flexWrap: 'wrap' }]}>
          <Pill icon={<UsersPlus size={19} color={theme.text} />} label="invite" accessibilityLabel="invite someone" onPress={() => setInviting(true)} />
          <Pill primary icon={<LinkSimple size={18} color={theme.onAccent} />} label="send the link" accessibilityLabel="send the link" onPress={() => { if (jam.state) void shareLink(path); }} />
        </View>}
      </ScrollView>
    </SafeAreaView>
    {inviting && <JamSheet invite close={() => setInviting(false)} returnTo={path} navigate={router.push} />}
  </View>;
}

const SMALLEST_COVER = 80;
const GAP = 10;

const styles = StyleSheet.create({
  // the page fades out for 40 above the player
  page: { flexGrow: 1, paddingHorizontal: 16, paddingBottom: 40, gap: 12 },
  header: { flexDirection: 'row', alignItems: 'flex-start', gap: 12 },
  stacked: { alignItems: 'flex-start' },
  leave: { minHeight: 44, justifyContent: 'center' },
  needs: { gap: 10 },
  solo: { flex: 1, alignItems: 'center', justifyContent: 'center', gap: GAP },
  words: { alignItems: 'center', gap: 6 },
  row: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  next: { flex: 1, minHeight: 52, flexDirection: 'row', alignItems: 'center', gap: 10 },
  plus: { width: 42, height: 42, borderRadius: 8, alignItems: 'center', justifyContent: 'center' },
});
