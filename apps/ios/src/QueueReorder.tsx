import { Fragment, useEffect, useMemo, useRef, useState, type ReactNode, type RefObject } from 'react';
import { DotsSix as GripHorizontal } from './icons';
import { Animated, PanResponder, StyleSheet, useWindowDimensions, View, type ScrollViewInstance, type ViewInstance } from 'react-native';
import * as Haptics from 'expo-haptics';
import { GestureDetector, useCompetingGestures, usePanGesture } from 'react-native-gesture-handler';
import { useAppearance } from './appearance';
import { arrange, autoscrollVelocity, dragTarget, type Label, type Row } from '@plyr/next-core/behaviors/reorder';
import { useCancelOnLeave } from './behaviors/use-cancel-on-leave';
import { useReorderHandle } from './behaviors/use-reorder-handle';
import { fades, leave, spring, springTiming } from './motion';

export interface ScrollMetrics { offset: number; height: number; contentHeight: number }
interface Drag<T> {
  queue: T[]; start: number; from: number; to: number;
  initialY: number; pointerY: number; initialScroll: number; offset: number;
  top: number; bottom: number; rows: Row[];
  heads: Label[]; shifts: number[];
  /** Let go: the lifted row is gliding into its place before the list takes the move. */
  settling?: boolean;
}

/** Rows that lift and move by their grip and swipe away to remove: the queue's, and any other list a person orders (an album's tracks). */
export function QueueReorder<T>({ queue: items, start, end, heads: headings = [], move, remove, renderTrack, renderHeader, scrollRef, scrollMetrics, onDragging, keyOf, labelOf, still }: {
  queue: T[]; keyOf(item: T): string; labelOf(item: T): string;
  /** A row that ignores hold and swipe for now, such as one being renamed. */
  still?(item: T): boolean; start: number; /** Rows past this index are left out (a collapsed list). */ end?: number; move(from: number, to: number): void; remove?(index: number): void;
  /** dismiss collapses the row out of the list before it is removed. */
  renderTrack(track: T, index: number, dismiss: () => void): ReactNode;
  /** The heading above the row at a `heads` index: it stays with the rows under it while one of them is dragged. */
  renderHeader?(index: number): ReactNode;
  /** Where the headings are, by index, in order. Rows before a wall stay before it; one from after it that passes it joins them. */
  heads?: { at: number; wall?: boolean }[];
  scrollRef: RefObject<ScrollViewInstance | null>; scrollMetrics: RefObject<ScrollMetrics>;
  onDragging(value: boolean): void;
}) {
  const theme = useAppearance();
  // the same rows in the same order count as the same list, so a parent rebuilding its array mid-drag doesn't cancel it
  const order = useRef(items);
  if (order.current !== items && (order.current.length !== items.length || order.current.some((item, index) => keyOf(item) !== keyOf(items[index])))) order.current = items;
  const queue = order.current;
  const { width, height } = useWindowDimensions();
  // a row keeps its key while others come and go above it, so it moves instead of being drawn anew. the same track queued twice counts from the end.
  const keys = useMemo(() => {
    const seen = new Map<string, number>();
    return queue.toReversed().map(item => { const key = keyOf(item), copy = seen.get(key) ?? 0; seen.set(key, copy + 1); return copy ? `${key}:${copy}` : key; }).reverse();
  }, [queue]);
  const layouts = useRef(new Map<string, Row>());
  const headers = useRef(new Map<string, number>());
  // where each row and heading are drawn while a drag rearranges them, by row offset. A new order gets fresh
  // zero offsets in the same render that draws it, so the old drag offsets never show on the new rows.
  const drawn = useRef({ queue, start, rows: new Map<number, Animated.Value>(), heads: new Map<number, Animated.Value>() });
  if (drawn.current.queue !== queue || drawn.current.start !== start) drawn.current = { queue, start, rows: new Map(), heads: new Map() };
  const valueAt = (values: Map<number, Animated.Value>, offset: number) => {
    let value = values.get(offset);
    if (!value) values.set(offset, value = new Animated.Value(0));
    return value;
  };
  const shiftOf = (offset: number) => valueAt(drawn.current.rows, offset);
  const headShiftOf = (offset: number) => valueAt(drawn.current.heads, offset);
  const rest = () => {
    for (const value of [...drawn.current.rows.values(), ...drawn.current.heads.values()]) { value.stopAnimation(); value.setValue(0); }
  };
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
    const collapse = new Animated.Value(layouts.current.get(keys[at])?.height ?? 60);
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
    const { offset, to } = dragTarget(current.rows, current.from, rawOffset, current.heads);
    shiftOf(current.from).setValue(offset);
    if (to === current.to) { active.current = { ...current, pointerY, offset }; return; }
    void Haptics.selectionAsync().catch(() => {});
    const plan = arrange(current.rows, current.from, to, current.heads);
    plan.shifts.forEach((shift, offset) => { if (offset !== current.from) spring(shiftOf(offset), shift, 'snap', { useNativeDriver: false }).start(); });
    current.heads.forEach(({ at }, index) => spring(headShiftOf(at), plan.labels[index], 'snap', { useNativeDriver: false }).start());
    active.current = { ...current, pointerY, offset, to, shifts: plan.shifts };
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
    const measured = keys.slice(start, end).flatMap(key => layouts.current.get(key) ?? []);
    if (measured.length !== queue.slice(start, end).length) return;
    const heads = headings.flatMap(({ at, wall }) => {
      const top = headers.current.get(keys[at]);
      return at >= start && at - start < measured.length && top !== undefined ? [{ at: at - start, top, wall }] : [];
    });
    const request = ++pickup.current;
    scrollRef.current?.measureInWindow((_, top, __, height) => {
      if (request !== pickup.current || latest.current.queue !== queue || latest.current.start !== start) return;
      active.current = { queue, start, from: index, to: index, initialY: pointerY, pointerY,
        initialScroll: scrollMetrics.current.offset, offset: 0, rows: measured, top, bottom: top + height,
        heads, shifts: measured.map(() => 0) };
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
    setDrag({ ...current, settling: true });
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
    springTiming(shiftOf(current.from), current.shifts[current.from], 'snap', { useNativeDriver: false }).start(land);
  }

  return <View>
    {items.slice(start, end).map((track, offset) => {
      const lifted = drag?.from === offset;
      const key = keys[start + offset];
      const header = headings.some(head => head.at === start + offset) ? renderHeader?.(start + offset) : null;
      const gone = leaving?.queue === queue && leaving.at === start + offset && leaving.id === keyOf(track) ? leaving : null;
      return <Fragment key={key}>{header ? <Animated.View
        onLayout={event => { headers.current.set(key, event.nativeEvent.layout.y); }}
        style={{ transform: [{ translateY: headShiftOf(offset) }] }}>{header}</Animated.View> : null}<Animated.View onLayout={event => {
        if (!gone) layouts.current.set(key, { top: event.nativeEvent.layout.y, height: event.nativeEvent.layout.height });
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
      <GripHorizontal size={theme.grow(22, 1.3)} color={active ? theme.accent : theme.muted} />
    </View>
  </View>;
}

const styles = StyleSheet.create({
  row: { flexDirection: 'row', alignItems: 'center', minHeight: 60, borderRadius: 10, borderWidth: 1 },
  handle: { width: 44, alignSelf: 'stretch', alignItems: 'center', justifyContent: 'center', minHeight: 56 }
});
