import { Fragment, useEffect, useLayoutEffect, useRef, useState, type ReactNode, type RefObject } from 'react';
import { DotsSix as GripHorizontal } from './icons';
import { Animated, PanResponder, StyleSheet, useWindowDimensions, View, type ScrollViewInstance, type ViewInstance } from 'react-native';
import * as Haptics from 'expo-haptics';
import { GestureDetector, useCompetingGestures, usePanGesture } from 'react-native-gesture-handler';
import { useAppearance } from './appearance';
import { arrange, autoscrollVelocity, dragTarget, type Row, type Split } from '@plyr/next-core/behaviors/reorder';
import { useCancelOnLeave } from './behaviors/use-cancel-on-leave';
import { useReorderHandle } from './behaviors/use-reorder-handle';
import { fades, leave, spring, springTiming } from './motion';

export interface ScrollMetrics { offset: number; height: number; contentHeight: number }
interface Drag<T> {
  queue: T[]; start: number; from: number; to: number;
  initialY: number; pointerY: number; initialScroll: number; offset: number;
  top: number; bottom: number; rows: Row[];
  split?: Split; shifts: number[]; label: number; landing: number | null;
  /** Let go: the lifted row is gliding into its place before the list takes the move. */
  settling?: boolean;
}

/** Rows that lift and move by their grip and swipe away to remove: the queue's, and any other list a person orders (an album's tracks). */
export function QueueReorder<T>({ queue: items, start, end, split: splitIndex, move, remove, renderTrack, renderHeader, scrollRef, scrollMetrics, onDragging, keyOf, labelOf, still }: {
  queue: T[]; keyOf(item: T): string; labelOf(item: T): string;
  /** A row that ignores hold and swipe for now, such as one being renamed. */
  still?(item: T): boolean; start: number; /** Rows past this index are left out (a collapsed list). */ end?: number; move(from: number, to: number): void; remove?(index: number): void;
  /** dismiss collapses the row out of the list before it is removed. */
  renderTrack(track: T, index: number, dismiss: () => void): ReactNode;
  /** Content above a row that stays put while that row is dragged, such as a section label. */
  renderHeader?(index: number): ReactNode;
  /** The index whose header splits the list in two (up next | keep playing): rows before it stay before it, a row from after it that passes it joins them. */
  split?: number;
  scrollRef: RefObject<ScrollViewInstance | null>; scrollMetrics: RefObject<ScrollMetrics>;
  onDragging(value: boolean): void;
}) {
  const theme = useAppearance();
  // the same rows in the same order count as the same list, so a parent rebuilding its array mid-drag doesn't cancel it
  const order = useRef(items);
  if (order.current !== items && (order.current.length !== items.length || order.current.some((item, index) => keyOf(item) !== keyOf(items[index])))) order.current = items;
  const queue = order.current;
  const { width, height } = useWindowDimensions();
  const layouts = useRef(new Map<number, Row>());
  const headers = useRef(new Map<number, number>());
  // where each row and the split label are drawn while a drag rearranges them, by row offset
  const shifts = useRef(new Map<number, Animated.Value>());
  const labelShift = useRef(new Animated.Value(0)).current;
  const shiftOf = (offset: number) => {
    let value = shifts.current.get(offset);
    if (!value) shifts.current.set(offset, value = new Animated.Value(0));
    return value;
  };
  const rest = () => { for (const value of shifts.current.values()) { value.stopAnimation(); value.setValue(0); } labelShift.stopAnimation(); labelShift.setValue(0); };
  const active = useRef<Drag<T> | null>(null);
  const pickup = useRef(0);
  const handles = useRef(new Map<number, ViewInstance>());
  const focusTarget = useRef<number | null>(null);
  const frame = useRef<number | undefined>(undefined);
  const latest = useRef({ queue, start, move, remove, onDragging });
  latest.current = { queue, start, move, remove, onDragging };
  const [drag, setDrag] = useState<Drag<T> | null>(null);
  const [leaving, setLeaving] = useState<{ at: number; id: string; height: Animated.Value; queue: T[] } | null>(null);
  const leavingNow = useRef(false);

  function cancel() {
    pickup.current++;
    active.current = null;
    if (frame.current !== undefined) cancelAnimationFrame(frame.current);
    frame.current = undefined;
    rest();
    setDrag(null);
    latest.current.onDragging(false);
  }
  // A move the list has taken draws every row in its new place, so the drag's offsets go before that frame shows.
  useLayoutEffect(() => { if (!active.current) rest(); }, [queue, start]);

  useEffect(() => {
    if (active.current && (active.current.queue !== queue || active.current.start !== start)) cancel();
    if (focusTarget.current !== null) {
      handles.current.get(focusTarget.current)?.focus();
      focusTarget.current = null;
    }
  }, [queue, start]);
  useEffect(() => { if (active.current) cancel(); }, [width, height]);
  // The collapsed row is gone once the queue it was removed from changes.
  useEffect(() => { setLeaving(current => current && current.queue !== queue ? null : current); }, [queue]);

  /** Collapses a row (already slid out by a swipe, or still in place from its x) and removes it once the gap has closed. */
  function dismiss(offset: number) {
    const remove = latest.current.remove;
    if (!remove || leavingNow.current || active.current) return false;
    const from = latest.current.queue, at = latest.current.start + offset, item = from[at], id = item === undefined ? undefined : keyOf(item);
    if (!id) return false;
    if (theme.reduceMotion) { remove(at); return true; }
    leavingNow.current = true;
    const collapse = new Animated.Value(layouts.current.get(offset)?.height ?? 60);
    setLeaving({ at, id, height: collapse, queue: from });
    springTiming(collapse, 0, 'snap', { useNativeDriver: false }).start(() => {
      leavingNow.current = false;
      // Find the track again: the next track starting, or another edit, may have shifted it meanwhile.
      const { queue: now, start: first } = latest.current;
      const index = now[at] !== undefined && keyOf(now[at]) === id && at >= first ? at : now.findIndex((track, position) => position >= first && keyOf(track) === id);
      if (index < 0) { setLeaving(null); return; }
      remove(index);
      // A removal the queue refuses (a live station, a rejected jam edit) must not leave the row collapsed.
      setTimeout(() => setLeaving(current => current && current.queue === latest.current.queue ? null : current), 1500);
    });
    return true;
  }
  useEffect(() => () => {
    pickup.current++;
    if (frame.current !== undefined) cancelAnimationFrame(frame.current);
    if (active.current) { active.current = null; latest.current.onDragging(false); }
  }, []);
  useCancelOnLeave(!!drag, cancel);

  function update(pointerY: number) {
    const current = active.current;
    if (!current) return;
    if (current.queue !== latest.current.queue || current.start !== latest.current.start) { cancel(); return; }
    const rawOffset = pointerY - current.initialY + scrollMetrics.current.offset - current.initialScroll;
    const { offset, to } = dragTarget(current.rows, current.from, rawOffset, current.split);
    shiftOf(current.from).setValue(offset);
    if (to === current.to) { active.current = { ...current, pointerY, offset }; return; }
    void Haptics.selectionAsync().catch(() => {});
    const plan = arrange(current.rows, current.from, to, current.split);
    plan.shifts.forEach((shift, offset) => { if (offset !== current.from) spring(shiftOf(offset), shift, 'snap', { useNativeDriver: false }).start(); });
    spring(labelShift, plan.label, 'snap', { useNativeDriver: false }).start();
    active.current = { ...current, pointerY, offset, to, shifts: plan.shifts, label: plan.label, landing: to === current.from ? null : plan.landing };
    setDrag(active.current);
  }

  function autoscroll() {
    const current = active.current;
    if (!current) return;
    const metrics = scrollMetrics.current;
    const velocity = autoscrollVelocity(current.pointerY, current.top, current.bottom);
    const offset = Math.max(0, Math.min(metrics.contentHeight - metrics.height, metrics.offset + velocity));
    if (velocity && offset !== metrics.offset) {
      metrics.offset = offset;
      scrollRef.current?.scrollTo({ y: offset, animated: false });
      update(current.pointerY);
    }
    frame.current = requestAnimationFrame(autoscroll);
  }

  function begin(index: number, pointerY: number) {
    const rows = queue.slice(start, end).map((_, offset) => layouts.current.get(offset));
    if (rows.some(row => !row)) return;
    const measured = rows.flatMap(row => row ? [row] : []);
    const at = splitIndex === undefined ? -1 : splitIndex - start;
    const labelTop = headers.current.get(at);
    const split = at >= 0 && at < measured.length && labelTop !== undefined && (at > 0 || measured.length > 1) ? { at, top: labelTop } : undefined;
    const request = ++pickup.current;
    scrollRef.current?.measureInWindow((_, top, __, height) => {
      if (request !== pickup.current || latest.current.queue !== queue || latest.current.start !== start) return;
      active.current = { queue, start, from: index, to: index, initialY: pointerY, pointerY,
        initialScroll: scrollMetrics.current.offset, offset: 0, rows: measured, top, bottom: top + height,
        split, shifts: measured.map(() => 0), label: 0, landing: null };
      setDrag(active.current);
      latest.current.onDragging(true);
      frame.current = requestAnimationFrame(autoscroll);
    });
  }

  /** Let go: the lifted row glides into the place the drag shows, then the list takes the move, so nothing jumps. */
  function finish() {
    const current = active.current;
    if (!current) return;
    pickup.current++;
    active.current = null;
    if (frame.current !== undefined) cancelAnimationFrame(frame.current);
    frame.current = undefined;
    setDrag({ ...current, settling: true, landing: null });
    const moved = current.from !== current.to;
    const land = () => {
      if (moved && current.queue === latest.current.queue && current.start === latest.current.start) {
        latest.current.move(current.start + current.from, current.start + current.to);
        // a move the queue refuses (a live station, a rejected jam edit) puts the rows back
        setTimeout(() => { if (!active.current && latest.current.queue === current.queue) rest(); }, 1500);
      } else rest();
      setDrag(null);
      latest.current.onDragging(false);
    };
    if (theme.reduceMotion) { land(); return; }
    spring(shiftOf(current.from), current.shifts[current.from], 'snap', { useNativeDriver: false }).start(land);
  }

  const landing = drag?.landing ?? null;
  return <View>
    {landing !== null && <View pointerEvents="none" style={{ position: 'absolute', top: landing, left: 8, right: 8, height: 2, borderRadius: 1, backgroundColor: theme.accent, zIndex: 3 }} />}
    {items.slice(start, end).map((track, offset) => {
      const lifted = drag?.from === offset;
      const header = renderHeader?.(start + offset);
      const gone = leaving?.queue === queue && leaving.at === start + offset && leaving.id === keyOf(track) ? leaving : null;
      return <Fragment key={`${keyOf(track)}:${start + offset}`}>{header ? <Animated.View
        onLayout={event => { headers.current.set(offset, event.nativeEvent.layout.y); }}
        style={start + offset === splitIndex ? { transform: [{ translateY: labelShift }] } : undefined}>{header}</Animated.View> : null}<Animated.View onLayout={event => {
        if (!gone) layouts.current.set(offset, { top: event.nativeEvent.layout.y, height: event.nativeEvent.layout.height });
      }} pointerEvents={gone ? 'none' : 'auto'} style={[styles.row, gone && { height: gone.height, minHeight: 0, overflow: 'hidden', opacity: gone.height.interpolate({ inputRange: [0, 24], outputRange: [0, 1], extrapolate: 'clamp' }) }, {
        zIndex: lifted ? 2 : 0, backgroundColor: lifted ? theme.surface : 'transparent',
        borderColor: lifted ? theme.accent : 'transparent',
        transform: [{ translateY: shiftOf(offset) }, { scale: lifted && !drag.settling ? 1.015 : 1 }],
        shadowColor: '#000', shadowOpacity: lifted ? (theme.dark ? 0.3 : 0.12) : 0,
        shadowRadius: 10, shadowOffset: { width: 0, height: 5 }, elevation: lifted ? 5 : 0
      }]}>
        <RowHold begin={pointerY => begin(offset, pointerY)} update={update} finish={finish} cancel={cancel} gone={!!gone} still={!!still?.(track)}
          remove={remove && !drag ? () => dismiss(offset) : undefined}>
          <View pointerEvents={drag ? 'none' : 'auto'} style={{ flex: 1, minWidth: 0 }}>{renderTrack(track, start + offset, () => dismiss(offset))}</View>
        </RowHold>
        <DragHandle register={node => { if (node) handles.current.set(offset, node); else handles.current.delete(offset); }}
          position={offset + 1} total={queue.length - start} label={labelOf(track)} active={!!lifted}
          begin={pointerY => begin(offset, pointerY)} update={update} finish={finish} cancel={cancel}
          move={delta => { if (!active.current) { focusTarget.current = offset + delta; move(start + offset, start + offset + delta); } }} />
      </Animated.View></Fragment>;
    })}
  </View>;
}

/** Hold anywhere on a row, then drag: a quick tap still plays it and a quick swipe still scrolls. */
function RowHold({ begin, update, finish, cancel, remove, gone, still, children }: {
  begin(y: number): void; update(y: number): void; finish(): void; cancel(): void; remove?: () => boolean; gone: boolean; still: boolean; children: ReactNode;
}) {
  const theme = useAppearance();
  const { width } = useWindowDimensions();
  const latest = useRef({ begin, update, finish, cancel, remove });
  latest.current = { begin, update, finish, cancel, remove };
  const held = useRef(false);
  const slide = useRef(new Animated.Value(0)).current;
  const swiped = useRef(0);
  // A row that stays mounted after its collapse (the next track has the same key) slides back in.
  useEffect(() => { if (!gone) slide.setValue(0); }, [gone, slide]);
  const hold = usePanGesture({
    runOnJS: true, enabled: !still, activateAfterLongPress: 320,
    onActivate: event => {
      held.current = true;
      void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium).catch(() => {});
      latest.current.begin(event.absoluteY);
    },
    onUpdate: event => { if (held.current) latest.current.update(event.absoluteY); },
    onFinalize: event => {
      if (!held.current) return;
      held.current = false;
      if (event.canceled) latest.current.cancel(); else latest.current.finish();
    },
  });
  const swipe = usePanGesture({
    runOnJS: true, enabled: !!remove && !still, activeOffsetX: -16, failOffsetY: [-12, 12],
    onBegin: () => { swiped.current = 0; },
    onUpdate: event => { swiped.current = Math.min(0, event.translationX); slide.setValue(swiped.current); },
    onFinalize: event => {
      if (!event.canceled && swiped.current < -96 && latest.current.remove) {
        void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light).catch(() => {});
        const remove = latest.current.remove;
        // slide the rest of the way out, red strip filling the row, then the list collapses the gap
        if (theme.reduceMotion) { remove(); slide.setValue(0); }
        else leave(slide, -width, fades.quick + 40).start(() => {
          if (!remove()) spring(slide, 0).start();
        });
      } else spring(slide, 0).start();
    },
  });
  const gesture = useCompetingGestures(hold, swipe);
  // The row stays see-through (it sits on the queue's glass card); the red remove strip slides in from the right edge with it.
  return <GestureDetector gesture={gesture}><View style={{ flex: 1, minWidth: 0, borderRadius: 10, overflow: 'hidden' }}>
    {remove && <Animated.View pointerEvents="none" style={{ position: 'absolute', top: 0, bottom: 0, left: '100%', width: '100%', backgroundColor: theme.danger,
      justifyContent: 'center', paddingLeft: 16, transform: [{ translateX: slide }] }}>
      <Animated.Text style={{ color: '#fff', fontWeight: '700', fontSize: 13 * theme.scale, opacity: slide.interpolate({ inputRange: [-96, -24, 0], outputRange: [1, 0.4, 0] }) }}>remove</Animated.Text>
    </Animated.View>}
    <Animated.View style={{ transform: [{ translateX: slide }] }}>{children}</Animated.View>
  </View></GestureDetector>;
}

function DragHandle({ register, position, total, label, active, begin, update, finish, cancel, move }: {
  register(node: ViewInstance | null): void; position: number; total: number; label: string; active: boolean;
  begin(y: number): void; update(y: number): void; finish(): void; cancel(): void; move(delta: number): void;
}) {
  const theme = useAppearance();
  const handle = useReorderHandle({ label, position, total, moving: active, move });
  const latest = useRef({ begin, update, finish, cancel });
  latest.current = { begin, update, finish, cancel };
    const responder = useRef(PanResponder.create({
    onStartShouldSetPanResponder: () => true,
    onMoveShouldSetPanResponder: () => true,
    onPanResponderGrant: event => latest.current.begin(event.nativeEvent.pageY),
    onPanResponderMove: (_, gesture) => latest.current.update(gesture.moveY),
    onPanResponderRelease: () => latest.current.finish(),
    onPanResponderTerminate: () => latest.current.cancel(),
    onPanResponderTerminationRequest: () => false
  })).current;
  return <View ref={register} {...responder.panHandlers} {...handle} style={styles.handle}>
    <View style={{ width: 32, height: 36, alignItems: 'center', justifyContent: 'center' }}>
      <GripHorizontal size={22} color={active ? theme.accent : theme.muted} />
    </View>
  </View>;
}

const styles = StyleSheet.create({
  row: { flexDirection: 'row', alignItems: 'center', minHeight: 60, borderRadius: 10, borderWidth: 1 },
  handle: { width: 44, alignSelf: 'stretch', alignItems: 'center', justifyContent: 'center', minHeight: 56 }
});
