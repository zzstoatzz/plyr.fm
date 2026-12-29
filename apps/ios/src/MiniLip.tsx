import type { Track } from '@plyr/next-core/api';
import { clock } from '@plyr/next-core/chapters';
import { useEffect, useMemo, useRef, useState, type RefObject } from 'react';
import { PanResponder, StyleSheet, View, type GestureResponderHandlers, type ViewInstance } from 'react-native';
import Svg, { Defs, LinearGradient, Rect, Stop } from 'react-native-svg';
import { useAppearance } from './appearance';
import { useAdjustable } from './behaviors/use-adjustable';
import { usePlayback, usePlaybackTime } from './playback';

export type MiniScrub = { handlers: GestureResponderHandlers; dragging: number | undefined };

/** A sideways drag anywhere on the mini player scrubs; taps and vertical swipes go to what's under them. Spread `handlers` on the player's outer view. */
export function useMiniScrub(surface: RefObject<ViewInstance | null>, onScrub: (seconds: number | undefined) => void): MiniScrub {
  const player = usePlayback();
  const trackId = player.current?.id;
  const duration = player.status.duration || player.current?.metadata.duration_seconds || 0;
  const enabled = player.canSeek && duration > 0 && !player.live;
  const [dragging, setDragging] = useState<number>();
  const frame = useRef({ left: 0, width: 0 });
  const latest = useRef({ duration, enabled, seek: player.seek, onScrub });
  latest.current = { duration, enabled, seek: player.seek, onScrub };
  const measure = () => surface.current?.measureInWindow((left, _y, width) => { frame.current = { left, width }; });
  const at = (pageX: number) => {
    const { left, width } = frame.current;
    return width ? Math.max(0, Math.min(1, (pageX - left) / width)) * latest.current.duration : 0;
  };
  const update = (seconds: number | undefined) => { setDragging(seconds); latest.current.onScrub(seconds); };
  const handlers = useMemo(() => {
    const sideways = (dx: number, dy: number) => latest.current.enabled && Math.abs(dx) > 8 && Math.abs(dx) > Math.abs(dy) * 1.5;
    // Capture, so a drag that starts on the title or a button still scrubs; those give up their press when it does.
    return PanResponder.create({
      onMoveShouldSetPanResponderCapture: (_, gesture) => sideways(gesture.dx, gesture.dy),
      onMoveShouldSetPanResponder: (_, gesture) => sideways(gesture.dx, gesture.dy),
      onPanResponderTerminationRequest: () => false,
      onPanResponderGrant: (_, gesture) => { measure(); update(at(gesture.moveX)); },
      onPanResponderMove: (_, gesture) => update(at(gesture.moveX)),
      onPanResponderRelease: (_, gesture) => { void latest.current.seek(at(gesture.moveX)); update(undefined); },
      onPanResponderTerminate: () => update(undefined),
    }).panHandlers;
  }, []);
  useEffect(() => { measure(); }, [trackId]);
  // A new track or losing seek permission mid-drag (a jam host taking over) drops the drag.
  useEffect(() => { if (dragging !== undefined) update(undefined); }, [trackId, enabled]);
  useEffect(() => () => latest.current.onScrub(undefined), []);
  return { handlers, dragging };
}

/** The mini player's progress as a soft accent wash filling it. */
export function MiniLip({ track, capsule, dragging }: { track: Track; capsule: boolean; dragging: number | undefined }) {
  const player = usePlayback();
  const time = usePlaybackTime();
  const theme = useAppearance();
  const duration = player.status.duration || track.metadata.duration_seconds || 0;
  const enabled = player.canSeek && duration > 0 && !player.live;
  const [{ width, height }, setSize] = useState({ width: 0, height: 0 });
  const radius = capsule ? height / 2 : 0;
  const position = Math.max(0, Math.min(duration, dragging ?? player.seekPreview ?? time));
  const adjustable = useAdjustable({ label: 'Playback position', value: position, min: 0, max: duration || 1, step: 10,
    text: `${clock(position)} of ${clock(duration)}`, onChange: seconds => void player.seek(seconds), disabled: !enabled });
  const fill = duration ? position / duration : 0;
  const at01 = (px: number) => width ? Math.max(0, Math.min(1, px / width)) : 0;
  const head = width * fill;
  // The front of the wash fades out rather than ending in a hard line.
  const stops = dragging === undefined
    ? [[0, 0.11], [at01(head - 32), 0.19], [at01(head + 16), 0]]
    : [[0, 0.15], [at01(head - 1), 0.28], [at01(head + 20), 0]];
  return <View pointerEvents="box-none" style={StyleSheet.absoluteFill} onLayout={event => setSize(event.nativeEvent.layout)}>
    <View pointerEvents="none" style={[StyleSheet.absoluteFill, { borderRadius: radius, overflow: 'hidden' }]}>
      <Svg style={StyleSheet.absoluteFill} width={width} height={height}>
        <Defs><LinearGradient id="mini-wash" x1="0" y1="0" x2="1" y2="0">
          {stops.map(([offset, opacity], index) => <Stop key={index} offset={offset} stopColor={theme.accent} stopOpacity={opacity} />)}
        </LinearGradient></Defs>
        <Rect width={width} height={height} fill="url(#mini-wash)" />
      </Svg>
      {dragging !== undefined && <View style={{ position: 'absolute', top: 7, bottom: 7, left: head - 1, width: 2, borderRadius: 1, backgroundColor: theme.accent }} />}
    </View>
    <View testID="mini-player-scrub" {...adjustable} style={{ position: 'absolute', left: 0, right: 0, bottom: 0, height: 12 }} />
  </View>;
}
