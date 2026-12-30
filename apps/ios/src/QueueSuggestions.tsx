import { useBlocked } from './moderation/blocking';
import { router } from 'expo-router';
import { useEffect, useRef, useState } from 'react';
import { Pressable, ScrollView, StyleSheet, View } from 'react-native';
import type { Track } from '@plyr/next-core/api';
import { trackArtwork } from '@plyr/next-core/artwork';
import { starters, type Starter } from '@plyr/next-core/queue-suggestions';
import { useAppearance } from './appearance';
import { useAuth } from './auth';
import { artistName, Cover } from './CatalogPieces';
import { ArrowClockwise, Check, Play, Plus } from './icons';
import { usePlayback } from './playback';
import { queueSuggestions, useQueueSuggestions } from './queue-suggestions-store';
import { Text } from './Text';
import Reanimated, { useAnimatedStyle, useSharedValue } from 'react-native-reanimated';
import { springTo } from './motion-ui';

const CARD = 118;
const LARGE_CARD = 200;
const GAP = 10;

/** Suggested tracks under the queue: + adds one without reshuffling the row. */
export function QueueSuggestionStrips() {
  const player = usePlayback();
  const theme = useAppearance();
  const store = useQueueSuggestions();
  const uri = player.current?.record.uri;
  const artistDid = player.current?.artist.did;
  // An added card shrinks out of its strip (both strips, if it sits in both) instead of staying as a checkmark.
  const [leaving, setLeaving] = useState<Set<string>>(new Set());
  const latest = useRef(player);
  latest.current = player;

  // The strips live in a session store: reopening the queue on the same track shows them as they were and asks for nothing.
  useEffect(() => {
    if (!uri) return;
    const current = latest.current.current;
    queueSuggestions.follow({ uri, artistDid, artistName: current ? artistName(current) : '', queue: () => ({ queue: latest.current.queue, index: latest.current.index }) });
  }, [uri, artistDid]);

  // Marked added at once, so closing the queue mid-animation never brings the card back; it stays drawn until it has shrunk away.
  const add = (track: Track) => { player.enqueue(track, true); queueSuggestions.added(track.id); setLeaving(previous => new Set([...previous, track.id])); };
  const leave = (id: string) => setLeaving(previous => { const next = new Set(previous); next.delete(id); return next; });
  // Anything already queued (or playing) stays out too, however it got there.
  const queued = new Set(player.queue.map(track => track.id));
  const blocked = useBlocked();
  const visible = (track: Track) => !blocked.has(track.artist.did) && (leaving.has(track.id) || (!store.added.has(track.id) && !queued.has(track.id)));
  const shownPicks = store.picks.filter(visible);
  // "more from" waits for the playing artist's own strip rather than showing the last artist's.
  const moreHere = !!store.moreFor && store.moreFor === artistDid;
  const shownMore = moreHere ? store.more.filter(visible) : [];

  return <>
    {shownPicks.length > 0 && <View style={styles.section}>
      <View style={styles.head}>
        <Text accessibilityRole="header" style={[styles.heading, { flexShrink: 1, color: theme.muted, fontFamily: theme.fontFamily, fontSize: 14 * theme.scale }]}>add to your queue</Text>
        <Pressable accessibilityRole="button" accessibilityLabel="Show other suggestions" onPress={() => queueSuggestions.refresh()} hitSlop={4}
          style={({ pressed }) => [styles.icon, { opacity: pressed ? 0.6 : 1 }]}>
          <ArrowClockwise size={18} color={theme.muted} />
        </Pressable>
      </View>
      <Strip tracks={shownPicks} leaving={leaving} add={add} leave={leave} />
    </View>}
    {moreHere && store.more.length > 1 && shownMore.length > 0 && <View style={styles.section}>
      <Text accessibilityRole="header" numberOfLines={1} style={[styles.heading, { color: theme.muted, fontFamily: theme.fontFamily, fontSize: 14 * theme.scale, paddingVertical: 10 }]}>more from {store.moreName}</Text>
      <Strip tracks={shownMore} leaving={leaving} add={add} leave={leave} />
    </View>}
  </>;
}

function Strip({ tracks, leaving, add, leave }: { tracks: Track[]; leaving: Set<string>; add: (track: Track) => void; leave: (id: string) => void }) {
  const { large } = useAppearance();
  return <ScrollView horizontal showsHorizontalScrollIndicator={false} style={{ marginHorizontal: -20 }} contentContainerStyle={{ paddingHorizontal: 20, gap: GAP }}
    snapToInterval={(large ? LARGE_CARD : CARD) + GAP} decelerationRate="fast">
    {tracks.map(track => <SuggestionCard key={track.id} track={track} leaving={leaving.has(track.id)} add={add} leave={leave} />)}
  </ScrollView>;
}

function SuggestionCard({ track, leaving, add, leave }: { track: Track; leaving: boolean; add: (track: Track) => void; leave: (id: string) => void }) {
  const theme = useAppearance();
  const reduceMotion = theme.reduceMotion;
  const card = theme.large ? LARGE_CARD : CARD;
  const life = useSharedValue(1);
  const latest = useRef(leave);
  latest.current = leave;
  useEffect(() => {
    if (!leaving) return;
    if (reduceMotion) { latest.current(track.id); return; }
    // the card shrinks away and its neighbours close the gap it leaves, on the UI thread
    life.value = springTo(0, 'snap', () => latest.current(track.id));
  }, [leaving, reduceMotion, life, track.id]);
  const shrink = useAnimatedStyle(() => ({ width: Math.max(0, life.value) * card, marginRight: (Math.min(1, life.value) - 1) * GAP,
    opacity: Math.max(0, life.value), transform: [{ scale: 0.85 + 0.15 * life.value }] }));
  const title = track.metadata.title;
  return <Reanimated.View pointerEvents={leaving ? 'none' : 'auto'} style={[{ overflow: 'hidden' }, shrink]}>
    <View style={{ width: card, gap: 2 }}>
      <Pressable accessibilityRole="link" accessibilityLabel={`${title} by ${artistName(track)}`} onPress={() => router.push({ pathname: '/track/[id]', params: { id: track.id } })}>
        <Cover uri={trackArtwork(track)} size={card} radius={10} />
      </Pressable>
      <Pressable accessibilityRole="button" accessibilityLabel={`Add ${title} to queue`} disabled={leaving}
        onPress={() => add(track)} hitSlop={6}
        style={({ pressed }) => [styles.plus, { top: card - 42, backgroundColor: theme.surface, opacity: pressed ? 0.7 : 1 }]}>
        <Plus size={16} color={theme.text} weight="bold" />
      </Pressable>
      <Text numberOfLines={1} style={{ marginTop: 4, color: theme.text, fontFamily: theme.fontFamily, fontSize: 14 * theme.scale, fontWeight: '600' }}>{title}</Text>
      <Text numberOfLines={1} style={{ color: theme.muted, fontFamily: theme.fontFamily, fontSize: 12.5 * theme.scale }}>{artistName(track)}</Text>
    </View>
  </Reanimated.View>;
}

/** The empty queue: ready-made stacks with real covers, added (or played) in one tap. */
export function QueueStarters() {
  const player = usePlayback();
  const theme = useAppearance();
  const { did } = useAuth();
  const offered = starters(!!did);
  const { stacks, started } = useQueueSuggestions();
  // Stacks stay loaded for the next time the queue empties; a new account, a used stack or a stale one loads again.
  useEffect(() => { queueSuggestions.showStacks(did); }, [did]);

  const start = (starter: Starter) => {
    const stack = stacks[starter.key];
    if (typeof stack !== 'object' || !stack.tracks.length) return;
    if (player.current) player.enqueueAll(stack.tracks, stack.label);
    else player.play(stack.tracks[0], stack.tracks, stack.label);
    queueSuggestions.started(starter.key);
  };

  return <View style={{ gap: 8 }}>
    <View style={{ gap: 2 }}>
      <Text accessibilityRole="header" style={{ color: theme.text, fontFamily: theme.fontFamily, fontSize: 17 * theme.scale, fontWeight: '700' }}>nothing up next</Text>
      <Text style={{ color: theme.muted, fontFamily: theme.fontFamily, fontSize: 14 * theme.scale }}>{player.current ? 'pick something to play after this one.' : 'pick a stack to start listening.'}</Text>
    </View>
    {/* rows like the queue's own, pulled out by their padding so the fans line up with the hero */}
    <View style={{ marginHorizontal: -8 }}>
      {offered.map(starter => {
        const stack = stacks[starter.key];
        if (stack === 'failed' || (typeof stack === 'object' && !stack.tracks.length)) return null;
        const ready = typeof stack === 'object';
        const label = `${player.current ? 'Add' : 'Play'} ${starter.title}`;
        const done = started.has(starter.key);
        // up to three different real covers: a stack with coverless tracks shows fewer, never blanks or the same picture twice
        const covers = ready ? [...new Set(stack.tracks.map(trackArtwork).filter((uri): uri is string => !!uri))].slice(0, 3) : [];
        return <View key={starter.key} style={styles.stackRow}>
          <Pressable accessible={false} importantForAccessibility="no-hide-descendants" disabled={!ready} onPress={() => start(starter)}
            style={({ pressed }) => [styles.fan, { opacity: pressed ? 0.8 : 1 }]}>
            {covers.length ? covers.map((uri, at) => <View key={uri} style={[styles.fanCover, { borderColor: theme.surface, zIndex: 3 - at },
              covers.length === 1 ? { left: 4, top: 2 } : { left: at * 6, top: at * 3, transform: [{ rotate: `${at * 3.5}deg` }] }]}>
              <Cover uri={uri} size={50} radius={6} instant />
            </View>) : <View style={[styles.fanCover, { width: 50, height: 50, backgroundColor: theme.raised, borderColor: theme.surface }]} />}
          </Pressable>
          <View style={{ flex: 1, minWidth: 0, gap: 1 }}>
            <Text style={{ color: theme.text, fontFamily: theme.fontFamily, fontSize: 15 * theme.scale, fontWeight: '700' }}>
              {starter.key === 'playlist' && ready ? stack.label : starter.title}</Text>
            <Text style={{ color: theme.muted, fontFamily: theme.fontFamily, fontSize: 12.5 * theme.scale }}>
              {ready ? `${stack.tracks.length} ${stack.tracks.length === 1 ? 'track' : 'tracks'} · ${starter.subtitle}` : starter.subtitle}</Text>
          </View>
          {starter.key === 'playlist' && <Pressable accessibilityRole="button" accessibilityLabel="Pick another playlist" onPress={() => queueSuggestions.reloadStack(starter.key)} hitSlop={4} style={styles.icon}>
            <ArrowClockwise size={16} color={theme.muted} />
          </Pressable>}
          <Pressable accessibilityRole="button" accessibilityLabel={label} disabled={!ready} onPress={() => start(starter)} hitSlop={6}
            style={({ pressed }) => [styles.round, { borderColor: done ? theme.accent : theme.border, backgroundColor: done ? theme.accent : 'transparent', opacity: !ready ? 0.4 : pressed ? 0.7 : 1 }]}>
            {done ? <Check size={16} color={theme.onAccent} weight="bold" /> : player.current ? <Plus size={16} color={theme.text} weight="bold" /> : <Play size={14} color={theme.text} weight="fill" />}
          </Pressable>
        </View>;
      })}
    </View>
  </View>;
}

const styles = StyleSheet.create({
  section: { gap: 2 },
  head: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  heading: { fontWeight: '600' },
  icon: { width: 40, height: 40, alignItems: 'center', justifyContent: 'center' },
  plus: { position: 'absolute', right: 6, width: 36, height: 36, borderRadius: 18, alignItems: 'center', justifyContent: 'center', boxShadow: '0px 4px 10px #00000047' },
  stackRow: { flexDirection: 'row', alignItems: 'center', gap: 12, paddingVertical: 6, paddingHorizontal: 8 },
  fan: { width: 64, height: 58 },
  fanCover: { position: 'absolute', borderWidth: 1.5, borderRadius: 7, overflow: 'hidden', boxShadow: '0px 3px 8px #0000004d' },
  round: { width: 36, height: 36, borderRadius: 18, borderWidth: 1.5, alignItems: 'center', justifyContent: 'center' }
});
