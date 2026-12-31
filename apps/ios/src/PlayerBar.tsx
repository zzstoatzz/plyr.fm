import { displayUrl, trackArtwork } from '@plyr/next-core/artwork';
import { Devices, X } from './icons';
import { deviceName } from '@plyr/next-core/device-label';
import { HEADER_SCALE, Text } from './Text';
import { router, usePathname } from 'expo-router';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Image, PixelRatio, Pressable, View, useWindowDimensions, type ViewInstance } from 'react-native';
import { playerSheet, setNowPlayingUp, useDrawnTrack, useFlying } from './player-sheet';
import { useClosesLast } from './behaviors/use-closes-last';
import { NextGlyph as SkipForward, PauseGlyph as Pause, PlayGlyph as Play } from './PlayerGlyph';
import { useAppearance } from './appearance';
import { playerShowsPause, usePlayback } from './playback';
import { Cover, artistName } from './CatalogPieces';
import { glassSurface } from './materials';
import { TrackLikes } from './TrackLikes';
import { NowPlaying } from './NowPlaying';
import { PlayerControl } from './PlayerControl';
import { useRadio } from './radio-session';
import { MiniLip, useMiniScrub } from './MiniLip';
import { clock } from '@plyr/next-core/chapters';
import { FaceStack } from './jam/FaceStack';
import { useAuth } from './auth';
import { usePlayRefusalToast } from './play-refusal-toast';

export function PlayerBar({ accessory = false }: { accessory?: boolean } = {}) {
  const player = usePlayback();
  const radio = useRadio();
  const { did } = useAuth();
  const theme = useAppearance();
  const path = usePathname();
  const { width, height, fontScale } = useWindowDimensions();
  const [expanded, setExpanded] = useState(false);
  useEffect(() => { setExpanded(false); }, [path]);
  usePlayRefusalToast(player.error ?? player.status.error, player.current ?? undefined, { open: expanded, onPage: !!player.current && path === `/track/${player.current.id}` });
  const flying = useFlying();
  const [scrub, setScrub] = useState<number>();
  const dock = useRef<ViewInstance>(null);
  const miniScrub = useMiniScrub(dock, setScrub);
  const present = !!player.current;
  const up = useClosesLast(expanded && present);
  useLayoutEffect(() => { setNowPlayingUp(up); return () => setNowPlayingUp(false); }, [up]);
  const track = useDrawnTrack(player.current);
  useEffect(() => {
    if (accessory) return; // GlassTabBar moves this bar, so it says where the dock is
    if (!present || width >= 600) { playerSheet.dockTop = undefined; return; }
    const frame = requestAnimationFrame(() => dock.current?.measureInWindow((_x, y, _width, tall) => {
      if (tall <= 0) return;
      playerSheet.dockTop = y;
      if (!playerSheet.modal) playerSheet.translation.setValue(y);
    }));
    return () => cancelAnimationFrame(frame);
  }, [accessory, present, width, height, theme.scale, path]);
  const art = player.current ? trackArtwork(player.current) : undefined;
  // Native mounts now playing on open; warm the size it draws the cover at, once the bar's own small one is in.
  const warm = () => { if (art) Image.prefetch(displayUrl(art, Math.min(width - 40, 372), PixelRatio.get())).catch(() => {}); };
  const [expandRequested, setExpandRequested] = useState(false);
  useEffect(() => {
    playerSheet.expand = () => setExpandRequested(true);
    return () => { playerSheet.expand = undefined; };
  }, []);
  useEffect(() => {
    // A request from outside the dock can land in the same commit that first shows the track; open once the dock has a place.
    if (!expandRequested || !present) return;
    setExpandRequested(false);
    setExpanded(true);
  }, [expandRequested, present]);
  const carried = flying ? { opacity: 0 } : undefined;
  if (!track) return null;
  const pause = playerShowsPause(player);
  const play = <PlayerControl primary label={pause ? 'Pause' : 'Play'} icon={pause ? Pause : Play}
    onPress={() => player.setPlaying(!pause)} busy={player.loading} />;
  const error = player.error ?? player.status.error;
  const stopRadio = <PlayerControl label="Stop radio" icon={X} onPress={radio.stop} />;
  const artist = artistName(track);
  const jam = player.jam;
  // on another device it says so too, and opening the player offers to join
  const there = player.jamElsewhere;
  const inJam = jam ? jam.here?.people.length ? jam.here.people : [jam.host] : there?.people ?? [];
  const subtitle = player.preparing ? "preparing…" : there ? `${artist}, you’re in a jam` : player.elsewhere ? `${player.elsewhere.playing ? 'playing' : 'paused'} on ${deviceName(player.elsewhere.label)}` : jam ? `${artist}, in a jam` : player.live ? `${artist} · ${player.live.station.label} radio` : artist;
  const compactAccessory = accessory && theme.scale * fontScale >= 1.6;
  const titleMaxScale = accessory ? 2.2 / theme.scale : theme.large ? HEADER_SCALE : undefined;
  const lineMaxScale = theme.large ? HEADER_SCALE : undefined;
  const identity = <Pressable accessibilityRole="button" accessibilityLabel={`Open now playing, ${track.metadata.title}, ${subtitle}`} onPress={() => setExpanded(true)}
    style={{ flex: 1, minWidth: 0, flexDirection: 'row', alignItems: 'center', gap: 10, minHeight: 44 }}>
    <View ref={node => { playerSheet.dock.art = node; }} style={carried}><Cover uri={art} size={40} radius={6} onSettle={warm} /></View>
    <View style={{ flex: 1, minWidth: 0 }}>
      <View ref={node => { playerSheet.dock.title = node; }} style={carried}><Text numberOfLines={1} maxFontSizeMultiplier={titleMaxScale}
        style={{ color: theme.text, fontSize: 14 * theme.scale, fontWeight: '700' }}>{track.metadata.title}</Text></View>
      {!compactAccessory && (scrub === undefined ? player.elsewhere && !there && !error
        // the device that holds the sound, in the accent so a quiet phone never reads as paused
        ? <View style={{ flexDirection: 'row', alignItems: 'center', gap: 4 }}><Devices size={13} color={theme.accent} />
            <Text numberOfLines={1} maxFontSizeMultiplier={lineMaxScale} style={{ flex: 1, color: theme.accent, fontSize: 12 * theme.scale, fontWeight: '700' }}>{deviceName(player.elsewhere.label)}</Text></View>
        : (jam || there) && !error && !player.preparing
          // others first: your own face says nothing new
          ? <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}><FaceStack people={[...inJam.filter(one => one !== did), ...inJam.filter(one => one === did)]} away={jam ? jam.here?.away : there?.away} size={16} />
              <Text numberOfLines={1} maxFontSizeMultiplier={lineMaxScale} style={{ flex: 1, color: there ? theme.accent : theme.text, fontSize: 12 * theme.scale, fontWeight: '600' }}>{there ? 'you’re in a jam' : 'jam'}</Text></View>
          : <Text numberOfLines={1} maxFontSizeMultiplier={lineMaxScale} style={{ color: theme.muted, fontSize: 12 * theme.scale }}>{subtitle}</Text>
        : <Text numberOfLines={1} maxFontSizeMultiplier={lineMaxScale} style={{ color: theme.accent, fontSize: 12 * theme.scale, fontWeight: '700', fontVariant: ['tabular-nums'] }}>{clock(scrub)} / {clock(player.status.duration || track.metadata.duration_seconds || 0)}</Text>)}
    </View>
  </Pressable>;
  return <>
    <View ref={dock} testID="player-dock" {...miniScrub.handlers} style={accessory ? { flex: 1, justifyContent: 'center', paddingHorizontal: 12 } : [glassSurface(theme), {
      borderWidth: 0, borderTopWidth: 1, paddingHorizontal: 12, paddingVertical: 4, overflow: 'hidden'
    }]}>
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 2 }}>
        <View style={{ flex: 1, minWidth: 0, flexDirection: 'row', alignItems: 'center' }}>{identity}{!player.privatePlayback && <TrackLikes key={track.id} track={track} iconOnly returnTo={path} />}</View>
        {play}{player.live ? stopRadio : <PlayerControl label="Next" icon={SkipForward} onPress={() => void player.next()} />}
      </View>
      {!player.live && <MiniLip key={track.id} track={track} capsule={accessory} dragging={miniScrub.dragging} />}
    </View>
    {up && <NowPlaying track={track} close={() => setExpanded(false)} navigate={target => { setExpanded(false); router.push(target); }} />}
  </>;
}
