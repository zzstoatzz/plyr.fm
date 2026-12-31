import { usePressIntent } from './use-press-intent';
import { Text, useTextStyle } from './Text';
import { createContext, useContext, useEffect, useId, useMemo, useRef, useState, type ReactNode, type Ref, type RefObject } from 'react';
import { KeepInViewContext } from './behaviors/keep-in-view';
import { ScrollEdgeProvider, useScrollEdge } from './behaviors/scroll-edge';
import { Link, type Href } from 'expo-router';
import { Keyboard, Pressable, ScrollView, StyleSheet, TextInput, type LayoutChangeEvent, type NativeScrollEvent, type NativeSyntheticEvent, type TextInputInstance, type TextInputProps, type ScrollViewProps, type ScrollViewInstance, View } from 'react-native';
import type { Glyph } from './PlayerGlyph';
import { useAppearance } from './appearance';
import { onAccent } from '@plyr/next-core/colors';

export function Action({ label, onPress, href, disabled, selected, primary, destructive, icon: Icon, onArtwork, onAccentFill, maxScale, accessibilityLabel }: {
  label: string; /** what VoiceOver says, where the words alone don't tell which one */ accessibilityLabel?: string; onPress?: () => void; href?: Href; disabled?: boolean; selected?: boolean; primary?: boolean; destructive?: boolean; icon?: Glyph; onArtwork?: boolean;
  /** Sits on an accent-filled surface, such as a coachmark. */
  onAccentFill?: boolean;
  /** Where its words stop growing with the phone's text size, for a button in a space that can't grow. */
  maxScale?: number;
}) {
  const theme = useAppearance();
  const [pressed, setPressed] = useState(false);
  const press = usePressIntent(onPress);
  const fill = primary ? destructive ? theme.danger : theme.accent : undefined;
  const ink = fill ? destructive ? onAccent(fill) : theme.onAccent : onAccentFill ? theme.onAccent : onArtwork ? '#ffffff' : destructive ? theme.danger : theme.text;
  const control = <Pressable accessibilityRole={href ? 'link' : 'button'} accessibilityLabel={accessibilityLabel} accessibilityState={{ disabled, selected }} aria-pressed={selected}
    disabled={disabled} onPointerDown={press.onPointerDown} onPress={press.onPress} onPressIn={() => { press.onPressIn(); setPressed(true); }} onPressOut={() => { press.onPressOut(); setPressed(false); }}
    style={{ ...styles.button, backgroundColor: fill ?? (onAccentFill ? pressed ? theme.onAccent + '26' : 'transparent' : onArtwork ? pressed ? '#ffffff33' : '#00000059' : pressed ? theme.hover : selected ? theme.surface : 'transparent'), opacity: disabled ? 0.5 : pressed && fill ? 0.85 : 1,
      borderColor: fill ?? (onAccentFill ? theme.onAccent : onArtwork ? '#ffffff80' : selected ? theme.accent : theme.line) }}>
    {Icon && <Icon size={18} color={ink} flat={!!fill} fill={primary ? ink : 'none'} />}
    <Text maxFontSizeMultiplier={maxScale} style={{ color: ink, fontFamily: theme.fontFamily, fontSize: 14 * theme.scale, fontWeight: '600', textAlign: 'center', textTransform: 'lowercase', flexShrink: 1 }}>{label}</Text>
  </Pressable>;
  return href ? <Link href={href} asChild>{control}</Link> : control;
}

/** What a page that needs an account shows without one. `to` is where signing in comes back to. */
export function SignInPrompt({ to, children }: { to: string; children: ReactNode }) {
  return <>
    <Copy>{children}</Copy>
    <View style={{ flexDirection: 'row' }}><Action primary label="sign in" href={{ pathname: '/login', params: { return_to: to } }} /></View>
  </>;
}

/** The page's scroll view, for a list inside it that drags rows (it scrolls the page near an edge and holds it still while dragging). */
export interface PageScroll { scrollRef: RefObject<ScrollViewInstance | null>; scrollMetrics: RefObject<{ offset: number; height: number; contentHeight: number }>; onDragging(value: boolean): void }
const PageScrollContext = createContext<PageScroll | null>(null);
export const usePageScroll = () => useContext(PageScrollContext);
export const PageScrollProvider = PageScrollContext.Provider;

/** For a screen's own scroll view: feed it `ref`, `dragging` and the `track` events, and wrap its content in `PageScrollProvider value={page}`. */
export function usePageScrollHost() {
  const ref = useRef<ScrollViewInstance | null>(null);
  const metrics = useRef({ offset: 0, height: 0, contentHeight: 0 });
  const [dragging, setDragging] = useState(false);
  const page = useMemo<PageScroll>(() => ({ scrollRef: ref, scrollMetrics: metrics, onDragging: setDragging }), []);
  const track = useMemo(() => ({
    onScroll: (event: NativeSyntheticEvent<NativeScrollEvent>) => { metrics.current.offset = event.nativeEvent.contentOffset.y; },
    onContentSizeChange: (_: number, height: number) => { metrics.current.contentHeight = height; },
    onLayout: (event: LayoutChangeEvent) => { metrics.current.height = event.nativeEvent.layout.height; }
  }), []);
  return { ref, page, dragging, track };
}

export function Page({ title, children, scrollRef, scrollEnabled = true, onScroll, onContentSizeChange, onLayout, testID }: { title?: string; children: ReactNode; scrollRef?: Ref<ScrollViewInstance> } & Pick<ScrollViewProps, 'scrollEnabled' | 'onScroll' | 'onContentSizeChange' | 'onLayout' | 'testID'>) {
  const theme = useAppearance();
  const scroll = useScrollEdge();
  const host = usePageScrollHost();
  return <ScrollView testID={testID} ref={node => { host.ref.current = node; if (typeof scrollRef === 'function') scrollRef(node); else if (scrollRef) scrollRef.current = node; }}
    scrollEnabled={scrollEnabled && !host.dragging} scrollEventThrottle={16}
    onScroll={event => { host.track.onScroll(event); scroll.props.onScroll(event); onScroll?.(event); }}
    onContentSizeChange={(width, height) => { host.track.onContentSizeChange(width, height); scroll.props.onContentSizeChange(width, height); onContentSizeChange?.(width, height); }}
    onLayout={event => { host.track.onLayout(event); scroll.props.onLayout(event); onLayout?.(event); }} contentInsetAdjustmentBehavior="automatic" keyboardShouldPersistTaps="handled" automaticallyAdjustKeyboardInsets style={{ backgroundColor: theme.background }} contentContainerStyle={styles.page}>
    {title ? <Text accessibilityRole="header" aria-level={1} style={{ color: theme.text, fontSize: 28 * theme.scale, fontFamily: theme.fontFamily, fontWeight: '700', textTransform: 'lowercase' }}>{title}</Text> : null}
    <PageScrollProvider value={host.page}><ScrollEdgeProvider edge={scroll.edge}>{children}</ScrollEdgeProvider></PageScrollProvider>
  </ScrollView>;
}

export function Copy({ children, live = false, center = false }: { children: ReactNode; live?: boolean; center?: boolean }) {
  const theme = useAppearance();
  return <Text accessibilityLiveRegion={live ? 'polite' : undefined} style={{ color: theme.muted, fontFamily: theme.fontFamily, fontSize: 15 * theme.scale, lineHeight: 22 * theme.scale, textAlign: center ? 'center' : undefined }}>{children}</Text>;
}

/** Typing text never drops below 16px: iOS Safari zooms the page into any smaller field on focus. */
export const inputFontSize = (scale: number) => Math.max(16, 16 * scale);

export function Field({ label, style, onFocus, onBlur, onContentSizeChange, multiline, plain, ...props }: TextInputProps & { label: string; /** a rounded search field: the label is its placeholder */ plain?: boolean }) {
  const theme = useAppearance();
  const id = useId();
  const [focused, setFocused] = useState(false);
  const input = useRef<TextInputInstance>(null);
  const keep = useContext(KeepInViewContext);
  const follow = focused && multiline ? keep : undefined;
  useEffect(() => {
    if (!follow) return;
    const reveal = () => { if (input.current) follow(input.current); };
    reveal();
    const shown = Keyboard.addListener('keyboardDidShow', reveal);
    return () => shown.remove();
  }, [follow]);
  const text = useTextStyle([styles.input, { backgroundColor: theme.surface, fontSize: inputFontSize(theme.scale),
    borderColor: focused ? theme.accent : theme.border, opacity: props.editable === false ? 0.6 : 1 },
    multiline && { minHeight: 112, maxHeight: 240, textAlignVertical: 'top' },
    plain && { backgroundColor: theme.hover, borderColor: 'transparent', borderRadius: 24, paddingLeft: 16 }, style]);
  return <View style={{ gap: 6, minWidth: 0 }}>
    {!plain && <Text nativeID={id} style={{ color: theme.text, fontSize: 15 * theme.scale, lineHeight: 22 * theme.scale, textTransform: 'lowercase' }}>{label}</Text>}
    <TextInput {...props} ref={input} accessibilityLabel={label} aria-labelledby={plain ? undefined : id} placeholderTextColor={theme.muted} multiline={multiline}
      onFocus={event => { setFocused(true); onFocus?.(event); }} onBlur={event => { setFocused(false); onBlur?.(event); }}
      onContentSizeChange={event => { if (follow && input.current) follow(input.current); onContentSizeChange?.(event); }}
      style={text} />
  </View>;
}

export function InlineLink({ href, children, standalone = false }: { href: Href; children: ReactNode; standalone?: boolean }) {
  const theme = useAppearance();
  return <Link href={href} style={{ color: theme.accent, textDecorationLine: 'underline', fontFamily: theme.fontFamily, fontSize: 15 * theme.scale, lineHeight: 22 * theme.scale, ...(standalone ? { minHeight: 44, paddingVertical: 11 } : {}) }}>{children}</Link>;
}

export const pageFrame = { width: '100%', maxWidth: 824, alignSelf: 'center', paddingHorizontal: 20 } as const;

export const row = { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 8 } as const;
const styles = StyleSheet.create({
  page: { ...pageFrame, gap: 16, paddingTop: 16, paddingBottom: 32 },
  button: { minHeight: 44, flexDirection: 'row', gap: 8, justifyContent: 'center', alignItems: 'center', borderRadius: 24, borderWidth: 1, paddingHorizontal: 20, paddingVertical: 10, maxWidth: '100%' },
  input: { minHeight: 48, padding: 12, borderRadius: 8, borderWidth: 1 }
});
