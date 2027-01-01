import { useContext, useEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from 'react';
import { X } from './icons';
import { useIsFocused } from 'expo-router';
import { Animated, Modal, Platform, Pressable, ScrollView, StyleSheet, View, useWindowDimensions, type ScrollViewInstance, type ViewInstance } from 'react-native';
import { ScrollEdgeProvider, useScrollEdge } from './behaviors/scroll-edge';
import { SafeAreaProvider, initialWindowMetrics, useSafeAreaInsets } from 'react-native-safe-area-context';
import { KeepInViewContext, RevealContext, useKeepInView } from './behaviors/keep-in-view';
import { useKeyboardInset } from './behaviors/use-keyboard-inset';
import { useAppearance } from './appearance';
import { Heading } from './CatalogPieces';
import { useLayer } from './behaviors/use-layer';
import { sheetsAside } from './behaviors/sheets-aside';
import { useShown } from './behaviors/use-shown';
import { CompactRows, HeldMenu } from './ActionRow';
import type { MenuSlide } from './menu-slide';
import { Text } from './Text';
import { raiseToasts } from './toast';
import { shareOpen } from './share-open';
import { InNowPlaying, useNowPlayingUp } from './player-sheet';
import { spring } from './motion';
import { PageScrollProvider, usePageScrollHost } from './controls';

/** Where the control that opened a sheet sits in the window. */
export type Anchor = { x: number; y: number; width: number; height: number };
const MENU_WIDTH = 248;

/** A long-pressed row, shown lifted above the page with the menu beside it. `slide` follows the finger still on it. */
export type Lift = { anchor: Anchor; preview: ReactNode; slide: MenuSlide };

/** A form sheet's navigation bar: a way out on the left and its one action on the right, both always in view. */
export type SheetBar = { leading: ReactNode; trailing: ReactNode };

type SheetProps = {
  title: string; close: () => void; children: ReactNode; notice?: ReactNode; visible?: boolean; onDismiss?: () => void;
  bar?: SheetBar;
  /** On a wide window, open as a dropdown beside this control instead of a centered sheet. */
  anchor?: Anchor;
  lift?: Lift;
};

export function Sheet(props: SheetProps) {
  const { title, close, onDismiss, anchor, lift } = props;
  // a Modal outlives its screen losing focus, so a sheet follows its page: a link to another one hides it, coming back shows it again
  const focused = useIsFocused();
  const asked = focused && props.visible !== false;
  // a page opened from now playing mounts before now playing is gone. iOS shows one window per page, so the page's own
  // sheet waits its turn; asked for sooner it is dropped, or taken down along with now playing's and never put back
  const inNowPlaying = useContext(InNowPlaying);
  const behind = useNowPlayingUp() && !inNowPlaying;
  const waited = useRef(false);
  if (asked && behind) waited.current = true;
  const wanted = asked && !behind;
  // closed with the share sheet over it, iOS would only take the share sheet down and leave this one's empty window behind
  const sharing = useSyncExternalStore(shareOpen.subscribe, () => shareOpen.now, () => false);
  const held = useRef(false);
  const visible = wanted || sharing && held.current;
  held.current = visible;
  const theme = useAppearance();
  const { width } = useWindowDimensions();
  useLayer(visible);
  // sign-in opens over the app, and a sheet closed while that is still moving on top of it leaves its empty native
  // screen behind, which takes every touch. So a sheet steps aside before sign-in opens.
  const [aside, setAside] = useState(false);
  const [returned, setReturned] = useState(false);
  const { key, onShow } = useShown((returned || waited.current) && visible && !aside);
  const stepped = useRef<(() => void) | undefined>(undefined);
  const dismissed = useRef(onDismiss);
  dismissed.current = onDismiss;
  useEffect(() => {
    if (!visible) return;
    let away = false;
    const remove = sheetsAside.add({
      hide: () => new Promise<void>(resolve => { away = true; stepped.current = resolve; setAside(true); }),
      show: () => { away = false; setReturned(true); setAside(false); }
    });
    return () => {
      remove(!away);
      setReturned(false);
      stepped.current?.();
      stepped.current = undefined;
      // closed while aside: iOS has nothing left to dismiss, so it won't say so
      if (away) { setAside(false); dismissed.current?.(); }
    };
  }, [visible]);
  function onGone() {
    const step = stepped.current;
    stepped.current = undefined;
    if (step) step(); else onDismiss?.();
  }
  // Android takes a Modal down as soon as it's hidden and never calls onDismiss.
  const shown = visible && !aside;
  const wasShown = useRef(shown);
  useEffect(() => {
    if (Platform.OS === 'android' && wasShown.current && !shown) onGone();
    wasShown.current = shown;
  }, [shown]);
  const dropdown = !lift && !!anchor && width >= 800;
  // A Modal is its own native window; the app's safe area provider reports no insets inside it.
  return <Modal key={key} onShow={() => { onShow(); raiseToasts(); }} transparent accessibilityLabel={title} animationType={dropdown || theme.reduceMotion ? 'none' : 'fade'} visible={shown} onDismiss={onGone} onRequestClose={close}>
    <SafeAreaProvider><SheetBody {...props} /></SafeAreaProvider>
  </Modal>;
}

function SheetBody({ title, close, children, notice, anchor, lift, bar }: SheetProps) {
  const theme = useAppearance();
  const { width, height } = useWindowDimensions();
  const insets = useSafeAreaInsets();
  const [panel, setPanel] = useState(0);
  const keeper = useKeepInView();
  const edge = useScrollEdge();
  // rows that drag (an album's tracks) scroll the sheet near its edges and hold it still while moving
  const host = usePageScrollHost();
  const wide = width >= 800;
  const form = !!bar && !wide;
  // iOS form sheets leave the keyboard to their scroll view's native inset, which Android doesn't have.
  const keyboard = useKeyboardInset(!lift && !(anchor && wide) && (!form || Platform.OS !== 'ios'));
  if (lift) return <LiftedMenu title={title} close={close} lift={lift} notice={notice}>{children}</LiftedMenu>;
  if (anchor && wide) {
    const left = anchor.x - MENU_WIDTH - 6 >= 8 ? anchor.x - MENU_WIDTH - 6 : Math.min(anchor.x + anchor.width + 6, width - MENU_WIDTH - 8);
    const top = Math.max(8, Math.min(anchor.y + anchor.height / 2 - panel / 2, height - panel - 8));
    return <>
      <Pressable accessible={false} focusable={false} tabIndex={-1} aria-hidden onPress={close} style={StyleSheet.absoluteFill} />
      <View aria-label={title} onLayout={event => setPanel(event.nativeEvent.layout.height)} style={{
        position: 'absolute', left, top, width: MENU_WIDTH, maxHeight: height - 16, opacity: panel ? 1 : 0,
        backgroundColor: theme.surface, borderWidth: 1, borderColor: theme.line, borderRadius: 12, padding: 6,
        boxShadow: theme.dark ? '0px 12px 32px #000000a6' : '0px 12px 32px #00000029'
      }}>
        <CompactRows.Provider value>
          {notice && <View style={{ padding: 8, gap: 8 }}>{notice}</View>}
          <ScrollView {...edge.props} keyboardShouldPersistTaps="handled"><ScrollEdgeProvider edge={edge.edge}>{children}</ScrollEdgeProvider></ScrollView>
        </CompactRows.Provider>
      </View>
    </>;
  }
  // A form sheet on a phone keeps its height and lets the keyboard cover its lower part; its scroll view
  // insets for the keyboard and brings the focused field into view. Lifting it as well would count the keyboard twice.
  // Any other sheet rises to sit on the keyboard.
  return <View style={{ flex: 1, justifyContent: wide ? 'center' : 'flex-end', alignItems: 'center', paddingBottom: keyboard }}>
    <Pressable accessible={false} focusable={false} tabIndex={-1} aria-hidden onPress={() => { if (!shareOpen.now) close(); }}
      style={[StyleSheet.absoluteFill, { backgroundColor: '#0008' }]} />
    {/* the keyboard's top corners are round: the sheet shows behind them, not the page */}
    {!wide && keyboard > 0 && <View aria-hidden style={{ position: 'absolute', bottom: 0, width: '100%', maxWidth: 520, height: keyboard, backgroundColor: theme.surface }} />}
    <View accessibilityViewIsModal={true} style={{
      width: '100%', maxWidth: 520, borderTopLeftRadius: 22, borderTopRightRadius: 22, overflow: 'hidden',
      borderBottomLeftRadius: wide ? 22 : 0, borderBottomRightRadius: wide ? 22 : 0,
      backgroundColor: theme.surface, borderWidth: 1, borderBottomWidth: wide ? 1 : 0, borderColor: theme.hairline,
      ...(form ? { height: height - keyboard - Math.max(insets.top, initialWindowMetrics?.insets.top ?? 0) - 10 }
        : { maxHeight: height - keyboard - Math.max(insets.top, initialWindowMetrics?.insets.top ?? 0) - 10, paddingBottom: wide || keyboard ? 12 : insets.bottom })
    }}>
      {bar ? <View style={{ paddingHorizontal: 8, paddingVertical: 6, borderBottomWidth: StyleSheet.hairlineWidth, borderColor: theme.hairline }}>
        <View style={{ flexDirection: 'row', alignItems: 'center' }}>
          <View style={{ flex: 1, alignItems: 'flex-start' }}>{bar.leading}</View>
          {!theme.large && <Heading>{title}</Heading>}
          <View style={{ flex: 1, alignItems: 'flex-end' }}>{bar.trailing}</View>
        </View>
        {/* large words don't fit between the buttons */}
        {theme.large && <View style={{ paddingHorizontal: 12 }}><Heading>{title}</Heading></View>}
      </View> : <View style={{ paddingHorizontal: 20, paddingVertical: 8, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' }}>
        <View style={{ flex: 1, minWidth: 0 }}><Heading>{title}</Heading></View>
        <Pressable accessibilityRole="button" accessibilityLabel="Close" onPress={close} style={{ padding: 12, marginRight: -12 }}><X size={22} color={theme.text} /></Pressable>
      </View>}
      {notice && <View style={{ paddingHorizontal: 20, paddingTop: bar ? 12 : 0, paddingBottom: 12, gap: 12, borderBottomWidth: bar ? StyleSheet.hairlineWidth : 0, borderColor: theme.hairline }}>{notice}</View>}
      <ScrollView ref={node => { keeper.scroll.current = node; host.ref.current = node; }} {...edge.props} scrollEnabled={!host.dragging} scrollEventThrottle={16}
        onScroll={event => { keeper.onScroll(event); host.track.onScroll(event); edge.props.onScroll(event); }}
        onContentSizeChange={(width, height) => { host.track.onContentSizeChange(width, height); edge.props.onContentSizeChange(width, height); }}
        onLayout={event => { host.track.onLayout(event); edge.props.onLayout(event); }} style={form ? { flex: 1 } : undefined}
        keyboardShouldPersistTaps="handled" keyboardDismissMode={form ? 'interactive' : 'none'} automaticallyAdjustKeyboardInsets={form}
        contentContainerStyle={{ padding: 20, paddingTop: bar ? 16 : 4, paddingBottom: form ? 20 + insets.bottom : 20, gap: 12 }}>
        <KeepInViewContext.Provider value={form ? keeper.keep : undefined}><RevealContext.Provider value={form ? keeper.reveal : undefined}><PageScrollProvider value={host.page}><ScrollEdgeProvider edge={edge.edge}>{children}</ScrollEdgeProvider></PageScrollProvider></RevealContext.Provider></KeepInViewContext.Provider>
      </ScrollView>
    </View>
  </View>;
}

function LiftedMenu({ title, close, lift: { anchor, preview, slide }, notice, children }: {
  title: string; close: () => void; lift: Lift; notice?: ReactNode; children: ReactNode;
}) {
  const theme = useAppearance();
  const edge = useScrollEdge();
  const { width, height } = useWindowDimensions();
  const insets = useSafeAreaInsets();
  const [panel, setPanel] = useState(0);
  const shown = useRef(new Animated.Value(theme.reduceMotion ? 1 : 0)).current;
  const list = useRef<ScrollViewInstance>(null);
  const view = useRef<ViewInstance>(null);
  const reach = useRef({ content: 0, seen: 0, offset: 0 }).current;
  useEffect(() => slide.open({
    frame: () => view.current?.getBoundingClientRect(),
    scroll(dy) {
      const to = Math.max(0, Math.min(reach.content - reach.seen, reach.offset + dy));
      if (to === reach.offset) return false;
      reach.offset = to;
      list.current?.scrollTo({ y: to, animated: false });
      return true;
    },
  }), [slide, reach]);
  useEffect(() => {
    if (!panel || theme.reduceMotion) return;
    spring(shown, 1, 'settle').start();
  }, [panel, shown, theme.reduceMotion]);
  const top = insets.top + 8, bottom = height - insets.bottom - 8;
  const gap = 8;
  // never past the bottom of the screen: a menu too tall for the room beside its row scrolls
  const tallest = Math.max(200, bottom - top - gap - anchor.height);
  // Keep the row where it was when the menu fits below or above it; otherwise slide the row up just enough.
  const below = anchor.y + anchor.height + gap + panel <= bottom;
  const above = !below && anchor.y - gap - panel >= top;
  const rowTop = below || above ? anchor.y : Math.max(top, bottom - panel - gap - anchor.height);
  const menuTop = above ? anchor.y - gap - panel : rowTop + anchor.height + gap;
  const menuWidth = Math.min(MENU_WIDTH + 24, width - 16);
  const held = useMemo(() => ({ slide, above }), [slide, above]);
  const left = Math.max(8, Math.min(anchor.x + 8, width - menuWidth - 8));
  const scale = shown.interpolate({ inputRange: [0, 1], outputRange: [1, 1.03] });
  return <>
    <Pressable accessibilityRole="button" accessibilityLabel="Close menu" onPress={close} style={[StyleSheet.absoluteFill, { backgroundColor: theme.dark ? '#000000b8' : '#00000066' }]} />
    <Animated.View pointerEvents="none" style={{ position: 'absolute', left: anchor.x, top: rowTop, width: anchor.width, opacity: panel ? 1 : 0,
      transform: [{ scale }], boxShadow: theme.dark ? '0px 14px 30px #000000b0' : '0px 14px 30px #00000038', borderRadius: 12 }}>
      {preview}
    </Animated.View>
    <Animated.View accessibilityViewIsModal aria-label={title} onLayout={event => setPanel(event.nativeEvent.layout.height)} style={{
      position: 'absolute', left, top: menuTop, width: menuWidth, maxHeight: tallest, opacity: panel ? shown : 0,
      transform: [{ translateY: shown.interpolate({ inputRange: [0, 1], outputRange: [above ? 6 : -6, 0] }) }],
      backgroundColor: theme.surface, borderWidth: 1, borderColor: theme.line, borderRadius: 14, padding: 6,
      boxShadow: theme.dark ? '0px 16px 40px #000000c0' : '0px 16px 40px #00000033'
    }}>
      <CompactRows.Provider value>
        {notice && <View style={{ padding: 8, gap: 8 }}>{notice}</View>}
        <View ref={view} style={{ flexShrink: 1 }}>
          <ScrollView ref={list} {...edge.props} keyboardShouldPersistTaps="handled" bounces={false}
            onScroll={event => { reach.offset = event.nativeEvent.contentOffset.y; edge.props.onScroll(event); }}
            onContentSizeChange={(across, tall) => { reach.content = tall; edge.props.onContentSizeChange(across, tall); }}
            onLayout={event => { reach.seen = event.nativeEvent.layout.height; edge.props.onLayout(event); }}>
            <HeldMenu.Provider value={held}><ScrollEdgeProvider edge={edge.edge}>{children}</ScrollEdgeProvider></HeldMenu.Provider>
          </ScrollView>
        </View>
      </CompactRows.Provider>
    </Animated.View>
  </>;
}

/** A text button for a form sheet's bar. */
export function BarButton({ label, onPress, disabled, strong }: { label: string; onPress: () => void; disabled?: boolean; strong?: boolean }) {
  const theme = useAppearance();
  return <Pressable accessibilityRole="button" accessibilityLabel={label} accessibilityState={{ disabled }} disabled={disabled} onPress={onPress} hitSlop={8}
    style={({ pressed }) => ({ paddingHorizontal: 12, paddingVertical: 10, opacity: disabled ? 0.4 : pressed ? 0.6 : 1 })}>
    <Text style={{ color: theme.accent, fontFamily: theme.fontFamily, fontSize: 17 * theme.scale, fontWeight: strong ? '700' : '400', textTransform: 'lowercase' }}>{label}</Text>
  </Pressable>;
}
