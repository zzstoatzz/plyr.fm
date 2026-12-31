import { Text } from './Text';
import { stacked } from './stacked';
import { PlayingWave } from './PlayingWave';
import { CaretRight, Plus, InfinityLoop, UsersPlus, Remove, Repeat, RepeatOnce as Repeat1, Shuffle, Trash, SpeakerHigh as Volume2 } from './icons';
import { router } from 'expo-router';
import Slider from './Slider';
import { useState, type ReactNode, type RefObject } from 'react';
import { Pressable, type ScrollViewInstance, StyleSheet, View } from 'react-native';
import type { Track } from '@plyr/next-core/api';
import { useAppearance } from './appearance';
import type { QueueChunk } from '@plyr/next-core/queue-state';
import { trackArtwork } from '@plyr/next-core/artwork';
import { artistName, Cover, Heading } from './CatalogPieces';
import { formatDuration } from './home-state';
import { Action, Copy, InlineLink, row } from './controls';
import { usePlayback } from './playback';
import { useAppPreferences } from './preference-context';
import { Sheet } from './Sheet';
import { JamSheet } from './jam/JamSheet';
import { FaceStack } from './jam/FaceStack';
import { JamElsewhereBar } from './jam/JamElsewhereBar';
import { useFaces } from './account/faces';
import { useAuth } from './auth';
import { jamPeople } from '@plyr/next-core/jam-words';
import { entryOf } from '@plyr/next-core/jam-records';
import { jamRoomPath } from '@plyr/next-core/site-paths';
import { PlayOnSheet, PlayingElsewhereBar } from './PlayOn';
import { QueueReorder, type ScrollMetrics } from './QueueReorder';
import { QueueStarters, QueueSuggestionStrips } from './QueueSuggestions';
import { BLEED, HeroBackdrop } from './HeroPieces';
import { Coachmark } from './Coachmark';
import { markHintSeen, useHintPending } from './hints';
import { easeLayout } from './motion';
import { toast } from './toast';

/** Now playing, up next and played tracks: the queue screen on phones and the queue panel on desktop share it. */
export function QueueContent({ scrollRef, scrollMetrics, onDragging, returnTo = '/queue' }: {
  scrollRef: RefObject<ScrollViewInstance | null>; scrollMetrics: RefObject<ScrollMetrics>; onDragging: (dragging: boolean) => void; returnTo?: string;
}) {
  const player = usePlayback();
  const theme = useAppearance();
  const { preferences, setPreferences } = useAppPreferences();
  const [history, setHistory] = useState(false);
  // keep playing can run to dozens of tracks: show a few so the suggestions stay in reach, the rest on request
  const [continuationOpen, setContinuationOpen] = useState(false);
  const [dialog, setDialog] = useState<'clear' | 'volume' | 'play on' | 'jam' | null>(null);
  // in a jam the queue is everyone's: who's here on top, and who added each track beside it
  const jam = player.jam;
  const { did } = useAuth();
  const here = jam?.here?.people.length ? jam.here.people : jam ? [jam.host] : [];
  const adders = jam?.state && jam.state.queue.length === player.queue.length ? jam.state.queue.map(track => entryOf(track.key)?.did) : [];
  const faces = useFaces([...new Set([...here, ...adders.filter(one => one !== undefined)])]);
  const whose = (one: string) => one === did ? 'you' : faces[one]?.name ?? 'someone';
  const adder = (index: number) => { const one = adders[index]; return one ? { did: one, name: whose(one) } : undefined; };
  const upcoming = player.queue.slice(player.index + 1);
  // every piece of the account's queue has a heading and its own clear; a jam's queue, or one that stays on this device, is cleared whole
  const chunks = player.chunks ?? [];
  const last = chunks.at(-1);
  const listEnd = last?.tail && !continuationOpen && last.end - last.at > CONTINUATION_PREVIEW + 1 ? last.at + CONTINUATION_PREVIEW : undefined;
  const pieced = !player.privatePlayback && !player.jam && !player.live;
  const keepPlaying = () => {
    const on = !player.keepPlaying;
    easeLayout({ reduce: theme.reduceMotion });
    player.setKeepPlaying(on);
    setPreferences({ keepPlaying: on });
    toast.add(on ? 'keeps playing when your queue ends' : 'stops when your queue ends', 'success', 4000, undefined, 'keep playing');
  };
  const RepeatIcon = player.repeat === 'one' ? Repeat1 : Repeat;
  // The reorder hint gets its own room above the list until it is seen, so it never covers a row or shifts one mid-touch.
  const hintPending = useHintPending('queue.reorder');
  const learned = () => markHintSeen('queue.reorder');

  return <>
    {player.queueError && <Copy>{player.queueError}</Copy>}
    {player.current ? <>
      {trackArtwork(player.current) ? <View pointerEvents="none" style={{ position: 'absolute', zIndex: -1, top: 0, left: -BLEED, right: -BLEED }}>
        <HeroBackdrop uri={trackArtwork(player.current)!} height={400} under="text" />
      </View> : null}
      {jam && <Pressable accessibilityRole="button" accessibilityLabel={`Open ${jam.host === did ? 'your' : `${whose(jam.host)}’s`} jam`} onPress={() => router.push(jamRoomPath(jam.host, jam.key))}
        style={({ pressed }) => [styles.jam, theme.large && stacked.row, { backgroundColor: `${theme.accent}2e`, opacity: pressed ? 0.7 : 1 }]}>
        <FaceStack people={here} away={jam.here?.away} size={36} most={5} />
        <View style={[{ flex: 1, minWidth: 0, gap: 2 }, theme.large && stacked.words]}>
          <Text numberOfLines={1} style={{ color: theme.text, fontFamily: theme.fontFamily, fontSize: 15 * theme.scale, fontWeight: '700' }}>{jam.host === did ? 'your jam' : `${whose(jam.host)}’s jam`}</Text>
          <Text numberOfLines={1} style={{ color: theme.muted, fontFamily: theme.fontFamily, fontSize: 13 * theme.scale }}>{jamPeople(here.map(whose), jam.here?.count ?? here.length)}</Text>
        </View>
        <View style={theme.large && { position: 'absolute', top: 20, right: 12 }}><CaretRight size={16} color={theme.muted} /></View>
      </Pressable>}
      <View style={styles.section}>
        <View style={styles.header}>
          <Heading>now playing</Heading>
          <View style={styles.actions}>
            {!jam && !player.privatePlayback && !player.live && <IconButton label="Start a jam" onPress={() => setDialog('jam')}><UsersPlus size={theme.grow(20, 1.3)} color={theme.text} /></IconButton>}
            <IconButton label={`Repeat: ${player.repeat}`} disabled={!!jam} selected={player.repeat !== 'off'}
              onPress={() => player.setRepeat(player.repeat === 'off' ? 'all' : player.repeat === 'all' ? 'one' : 'off')}>
              <RepeatIcon size={theme.grow(20, 1.3)} off={player.repeat === 'off'} color={player.repeat === 'off' ? theme.muted : theme.accent} />
            </IconButton>
            <IconButton label="Volume" onPress={() => setDialog('volume')}><Volume2 size={theme.grow(20, 1.3)} color={theme.muted} /></IconButton>
          </View>
        </View>
        <NowPlayingHero track={player.current} playing={player.playingAnywhere} by={adder(player.index)} />
      </View>
      <View style={styles.section}>
        {player.privatePlayback && <Copy>this queue stays on this device and is not shared with jams.</Copy>}
        {player.deviceQueue && <Copy>this sign-in keeps your queue on this device. <InlineLink href={`/login?return_to=${encodeURIComponent(returnTo)}`}>sign in again</InlineLink> to sync it to your account.</Copy>}
        {player.jamElsewhere ? <JamElsewhereBar /> : <PlayingElsewhereBar openList={() => setDialog('play on')} />}
        {(upcoming.length > 0 || player.jam || pieced) && <View style={styles.header}>
          <Heading>up next</Heading>
          <View style={styles.actions}>
            <IconButton label="Shuffle upcoming" disabled={!player.canShuffle} onPress={player.shuffle}>
              <Shuffle size={theme.grow(20, 1.3)} color={theme.muted} />
            </IconButton>
            {pieced && <IconButton label="Keep playing" selected={player.keepPlaying} onPress={keepPlaying}>
              <InfinityLoop size={theme.grow(22, 1.3)} color={player.keepPlaying ? theme.accent : theme.muted} />
            </IconButton>}
            {!pieced && <IconButton label="Clear upcoming" disabled={!upcoming.length} onPress={() => setDialog('clear')}>
              <Trash size={theme.grow(20, 1.3)} color={theme.muted} />
            </IconButton>}
          </View>
        </View>}
        {jam && !jam.needs && <Pressable accessibilityRole="button" accessibilityLabel="Add songs to the jam" onPress={() => router.navigate('/search')}
          style={({ pressed }) => [styles.add, { opacity: pressed ? 0.6 : 1 }]}>
          <View style={[styles.addTile, { width: theme.grow(44), height: theme.grow(44), backgroundColor: `${theme.accent}2e` }]}><Plus size={theme.grow(20)} color={theme.accent} /></View>
          <Text style={{ color: theme.accent, fontFamily: theme.fontFamily, fontSize: 15 * theme.scale, fontWeight: '700' }}>add songs</Text>
        </Pressable>}
        {hintPending && upcoming.length > 1 && <View style={{ minHeight: 60 * theme.scale, justifyContent: 'center', paddingBottom: 6 }}>
          <Coachmark hint="queue.reorder" />
        </View>}
        {!upcoming.length && !player.privatePlayback && !player.jam && !player.live ? <QueueStarters />
          : upcoming.length ? <View style={styles.list}><QueueReorder queue={player.queue} keyOf={track => track.id} labelOf={track => track.metadata.title} start={player.index + 1} end={listEnd} heads={chunks.map(({ at, tail }) => ({ at, wall: !!tail }))} move={(from, to) => { player.move(from, to); learned(); }} remove={index => { player.remove(index); learned(); }}
          scrollRef={scrollRef} scrollMetrics={scrollMetrics} onDragging={onDragging}
          renderHeader={index => {
            const chunk = chunks.find(({ at }) => at === index);
            return chunk && <View style={{ paddingLeft: 8 }}><ChunkHead chunk={chunk} clear={() => { easeLayout({ reduce: theme.reduceMotion }); player.clearChunk(chunk); }} /></View>;
          }}
          renderTrack={(track, index, dismiss) => <QueueTrack track={track} by={adder(index)} play={() => player.jump(index)} remove={dismiss} />} />
          {listEnd !== undefined && <Pressable accessibilityRole="button" onPress={() => setContinuationOpen(true)}
            style={({ pressed }) => [styles.more, { backgroundColor: theme.raised, opacity: pressed ? 0.7 : 1 }]}>
            <Text style={{ color: theme.muted, fontFamily: theme.fontFamily, fontSize: 13.5 * theme.scale, fontWeight: '600' }}>show {player.queue.length - listEnd} more</Text>
          </Pressable>}</View>
          : !jam && <Copy>nothing queued. add tracks from their menus.</Copy>}
      </View>
      {!player.privatePlayback && !player.jam && !player.live && <QueueSuggestionStrips />}
      {player.index > 0 && <View style={styles.section}>
        <Pressable accessibilityRole="button" accessibilityState={{ expanded: history }} onPress={() => setHistory(!history)}
          style={{ minHeight: 44, justifyContent: 'center' }}>
          <Copy>{history ? 'hide' : 'show'} played tracks ({player.index})</Copy>
        </Pressable>
        {history && player.queue.slice(0, player.index).map((track, index) =>
          <QueueTrack key={`${track.id}:${index}`} track={track} play={() => player.jump(index)} />)}
      </View>}
    </> : player.privatePlayback || player.jam ? <Copy>pick a track to start listening.</Copy> : <QueueStarters />}
    {dialog === 'jam' && <JamSheet close={() => setDialog(null)} returnTo={returnTo} navigate={router.push} />}
    {dialog === 'clear' && <Sheet title="clear upcoming tracks?" close={() => setDialog(null)}>
      <Copy>the current track will keep playing.</Copy>
      <View style={row}>
        <Action label="Cancel" onPress={() => setDialog(null)} />
        <Action label="Clear upcoming" primary onPress={() => { player.clear(); setDialog(null); }} />
      </View>
    </Sheet>}
    {dialog === 'play on' && <PlayOnSheet close={() => setDialog(null)} />}
    {dialog === 'volume' && <Sheet title="volume" close={() => setDialog(null)}>
      <Slider accessibilityLabel="Volume" minimumValue={0} maximumValue={1} value={preferences.volume}
        minimumTrackTintColor={theme.accent} onSlidingComplete={(volume) => setPreferences({ volume })} />
    </Sheet>}
  </>;
}

/** What these songs arrived as, and the way to let go of just them. Keep playing fills itself up again, so its button turns it off instead. */
function ChunkHead({ chunk, clear }: { chunk: QueueChunk; clear: () => void }) {
  const theme = useAppearance();
  if (chunk.tail === 'generated') return <View style={[styles.header, styles.chunk, { minHeight: 50 }]}>
    <Text accessibilityRole="header" style={{ color: theme.muted, fontFamily: theme.fontFamily, fontSize: 15 * theme.scale, fontWeight: '600' }}>keep playing</Text>
  </View>;
  const name = chunk.label === undefined ? 'your songs' : `from ${chunk.label}`, count = chunk.end - chunk.at;
  return <View style={[styles.header, styles.chunk]}>
    <View accessible accessibilityRole="header" accessibilityLabel={`${name}, ${count} ${count === 1 ? 'track' : 'tracks'}`} style={[styles.chunkName, theme.large && styles.chunkNameLarge]}>
      <Text numberOfLines={theme.large ? 2 : 1} style={{ flexShrink: 1, color: theme.muted, fontFamily: theme.fontFamily, fontSize: 15 * theme.scale, fontWeight: '600' }}>{name}</Text>
      <Text style={{ color: theme.muted, opacity: 0.75, fontFamily: theme.fontFamily, fontSize: 13 * theme.scale, fontVariant: ['tabular-nums'] }}>{count}</Text>
    </View>
    <Pressable accessibilityRole="button" accessibilityLabel={`Clear ${name}`} onPress={clear} style={({ pressed }) => [styles.clear, { opacity: pressed ? 0.6 : 1 }]}>
      <Text style={{ color: theme.accent, fontFamily: theme.fontFamily, fontSize: 14 * theme.scale, fontWeight: '600' }}>clear</Text>
    </Pressable>
  </View>;
}

type Adder = { did: string; name: string };

function NowPlayingHero({ track, playing, by }: { track: Track; playing: boolean; by?: Adder }) {
  const theme = useAppearance();
  const player = usePlayback();
  return <View style={[styles.hero, theme.large && stacked.row]}>
    <Pressable accessibilityRole="button" accessibilityLabel={`${playing ? 'Pause' : 'Play'} ${track.metadata.title}`} onPress={player.toggle}
      style={({ pressed }) => ({ opacity: pressed ? 0.8 : 1 })}>
      <Cover uri={trackArtwork(track)} size={132} radius={12} />
    </Pressable>
    <View style={[{ flex: 1, minWidth: 0, gap: 3, paddingBottom: 4 }, theme.large && stacked.words]}>
      {playing && <PlayingWave color={theme.accent} />}
      <Text numberOfLines={3} style={{ color: theme.text, fontFamily: theme.fontFamily, fontSize: 22 * theme.scale, lineHeight: 26 * theme.scale, fontWeight: '700' }}>{track.metadata.title}</Text>
      <Text numberOfLines={1} style={{ color: theme.muted, fontFamily: theme.fontFamily, fontSize: 15 * theme.scale }}>{artistName(track)}</Text>
      {by && <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6, paddingTop: 2 }}><FaceStack people={[by.did]} size={theme.grow(18)} />
        <Text numberOfLines={1} style={{ flex: 1, color: theme.text, fontFamily: theme.fontFamily, fontSize: 13 * theme.scale }}>{by.name} added this</Text></View>}
    </View>
  </View>;
}

function QueueTrack({ track, by, play, remove }: { track: Track; by?: Adder; play?: () => void; remove?: () => void }) {
  const theme = useAppearance();
  const title = track.metadata.title;
  const artist = artistName(track);
  const contents = <>
    <Cover uri={trackArtwork(track)} size={theme.grow(44)} />
    <View style={[{ flex: 1, minWidth: 0, gap: 3 }, theme.large && stacked.words]}>
      <Text numberOfLines={1} style={{ color: theme.text, fontFamily: theme.fontFamily, fontSize: 15 * theme.scale, fontWeight: '600' }}>{title}</Text>
      <Text numberOfLines={1} style={{ color: theme.muted, fontFamily: theme.fontFamily, fontSize: 13 * theme.scale }}>{artist}</Text>
    </View>
    {by ? <View accessibilityLabel={`${by.name} added this`} style={{ flexDirection: 'row', alignItems: 'center', gap: 6, maxWidth: theme.large ? '100%' : '34%' }}>
      <Text numberOfLines={1} style={{ flexShrink: 1, color: theme.muted, fontFamily: theme.fontFamily, fontSize: 12 * theme.scale }}>{by.name}</Text><FaceStack people={[by.did]} size={theme.grow(22)} />
    </View> : track.metadata.duration_seconds ? <Text style={{ color: theme.muted, fontFamily: theme.fontFamily, fontSize: 12 * theme.scale, fontVariant: ['tabular-nums'] }}>{formatDuration(track.metadata.duration_seconds)}</Text> : null}
  </>;
  return <View style={styles.trackRow}>
    {play ? <Pressable accessibilityRole="button" accessibilityLabel={`Play ${title} by ${artist}`} onPress={play}
      style={({ pressed }) => [styles.track, theme.large && stacked.row, { opacity: pressed ? 0.65 : 1 }]}>{contents}</Pressable>
      : <View style={[styles.track, theme.large && stacked.row]}>{contents}</View>}
    {remove && <IconButton label={`Remove ${title} from queue`} onPress={remove}><Remove size={theme.grow(18, 1.3)} color={theme.muted} /></IconButton>}
  </View>;
}

function IconButton({ label, selected, disabled, onPress, children }: {
  label: string; selected?: boolean; disabled?: boolean; onPress: () => void; children: ReactNode;
}) {
  return <Pressable accessibilityRole="button" accessibilityLabel={label} accessibilityState={{ selected, disabled }}
    disabled={disabled} onPress={onPress} style={({ pressed }) => [styles.icon, { opacity: disabled ? 0.35 : pressed ? 0.65 : 1 }]}>
    {children}
  </Pressable>;
}

const styles = StyleSheet.create({
  section: { gap: 4 },
  jam: { flexDirection: 'row', alignItems: 'center', gap: 12, minHeight: 60, paddingHorizontal: 12, paddingVertical: 10, borderRadius: 14 },
  // the largest text sizes leave no room beside the heading: the buttons take the next line instead of leaving the screen
  header: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between' },
  actions: { flexDirection: 'row', flexWrap: 'wrap', marginLeft: 'auto' },
  chunk: { paddingTop: 6 },
  chunkName: { flexGrow: 1, flexShrink: 1, flexBasis: 0, minWidth: 0, flexDirection: 'row', alignItems: 'center', gap: 8 },
  chunkNameLarge: { flexGrow: 0, flexBasis: 'auto', maxWidth: '100%', paddingRight: 13 },
  // the word lines up with the remove buttons under it
  clear: { minHeight: 44, marginLeft: 'auto', paddingHorizontal: 13, justifyContent: 'center' },
  trackRow: { flexDirection: 'row', alignItems: 'center' },
  track: { flex: 1, minWidth: 0, flexDirection: 'row', alignItems: 'center', gap: 12, paddingVertical: 6, paddingHorizontal: 8 },
  icon: { width: 44, height: 44, alignItems: 'center', justifyContent: 'center' },
  hero: { flexDirection: 'row', alignItems: 'flex-end', gap: 14, paddingVertical: 4 },
  // no card around the list: rows pull out by their own padding so covers line up with the hero
  list: { marginHorizontal: -8 },
  add: { flexDirection: 'row', alignItems: 'center', gap: 12, paddingVertical: 6 },
  addTile: { borderRadius: 8, alignItems: 'center', justifyContent: 'center' },
  more: { alignSelf: 'flex-start', marginTop: 6, marginLeft: 8, minHeight: 36, paddingHorizontal: 14, borderRadius: 18, justifyContent: 'center' }
});

const CONTINUATION_PREVIEW = 5;
