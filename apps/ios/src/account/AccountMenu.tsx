import * as Haptics from 'expo-haptics';
import { useEffect, useRef, useState } from 'react';
import { AccessibilityInfo, ActivityIndicator, Animated, BackHandler, Pressable, ScrollView, StyleSheet, View, useWindowDimensions, type ScrollViewInstance, type ViewInstance } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { otherAccounts, switchAccount, SwitchError, useAuth, type OtherAccount } from '../auth';
import { useAppearance } from '../appearance';
import { useLayer } from '../behaviors/use-layer';
import { Cover } from '../CatalogPieces';
import { Users } from '../icons';
import { spring } from '../motion';
import { Text } from '../Text';
import { LARGE_TEXT } from '../text-size';
import { accountUnder, onAccountHold, touchPoint, type Point, type Row } from './account-hold';
import { AccountSheet, type FailedSwitch } from './AccountSheet';
import { useFaces } from './faces';

const WIDTH = 272;
const SIDE = 14;
const PAD = 6;

type Slide = { over(at: Point): void; lift(at?: Point): void };

/** What holding the you tab opens: the accounts to switch to, or the whole account sheet when there are none. */
export function AccountMenuHost() {
  const { did } = useAuth();
  const [menu, setMenu] = useState<{ clear: number; others: OtherAccount[] }>();
  const [sheet, setSheet] = useState<{ listed?: boolean; failed?: FailedSwitch }>();
  const slide = useRef<Slide>(null);
  useEffect(() => did ? onAccountHold({
    open(clear) {
      const others = otherAccounts();
      if (others.some(item => item.signedIn)) setMenu({ clear, others });
      else setSheet({ listed: others.length > 0 });
    },
    over: at => slide.current?.over(at),
    lift: at => slide.current?.lift(at),
  }) : undefined, [did]);
  return <>
    {menu && <AccountMenu {...menu} slide={slide} close={() => setMenu(undefined)} more={next => { setMenu(undefined); setSheet(next); }} />}
    {sheet && <AccountSheet {...sheet} close={() => setSheet(undefined)} />}
  </>;
}

function AccountMenu({ clear, others, slide, close, more }: {
  clear: number; others: OtherAccount[]; slide: { current: Slide | null }; close: () => void; more: (sheet: { listed?: boolean; failed?: FailedSwitch }) => void;
}) {
  const theme = useAppearance();
  const { width, height, fontScale } = useWindowDimensions();
  // a name on one line of the narrow menu would be cut to a few letters
  const large = fontScale > LARGE_TEXT;
  const across = large ? width - SIDE * 2 : WIDTH;
  const insets = useSafeAreaInsets();
  const faces = useFaces(others.map(item => item.did));
  const [under, setUnder] = useState<string>();
  const [busy, setBusy] = useState<string>();
  const list = useRef<ScrollViewInstance>(null);
  const nearest = useRef<ViewInstance>(null);
  const spot = useRef<string | undefined>(undefined);
  const measured = useRef({ tall: 0, scrolled: 0, rows: new Map<string, { y: number; height: number }>() }).current;
  const shown = useRef(new Animated.Value(theme.reduceMotion ? 1 : 0)).current;
  useLayer(true);
  useEffect(() => { spring(shown, 1, 'snap', { reduce: theme.reduceMotion }).start(); }, [shown, theme.reduceMotion]);
  useEffect(() => {
    const back = BackHandler.addEventListener('hardwareBackPress', () => { close(); return true; });
    return () => back.remove();
  }, [close]);
  useEffect(() => { if (nearest.current) AccessibilityInfo.sendAccessibilityEvent(nearest.current, 'focus'); }, []);

  // the last one used sits closest to the thumb, and any that need signing in again furthest from it
  const rows = [...others.filter(item => item.signedIn), ...others.filter(item => !item.signedIn)].reverse();
  const last = rows[rows.length - 1]?.did;
  const named = (item: OtherAccount) => faces[item.did]?.name || (item.handle ? '@' + item.handle : 'that account');

  async function select(did: string) {
    if (busy) return;
    setBusy(did);
    try { await switchAccount(did); close(); }
    catch (error) { more({ listed: true, failed: { did, reason: error instanceof SwitchError ? error.reason : undefined } }); }
  }

  function mark(did: string | undefined) {
    if (spot.current === did) return;
    spot.current = did;
    setUnder(did);
    if (did) void Haptics.selectionAsync().catch(() => {});
  }
  function find(at: Point) {
    const bottom = height - clear - PAD, top = bottom - measured.tall;
    const reach: Row[] = others.flatMap(({ did, signedIn }) => {
      const row = signedIn && measured.rows.get(did);
      return row ? [{ did, top: top + row.y - measured.scrolled, bottom: top + row.y + row.height - measured.scrolled }] : [];
    });
    return accountUnder(at, width - SIDE - across, { top, bottom }, reach);
  }
  // set while the menu is up only, so a later touch on the tabs finds nothing to switch
  useEffect(() => {
    slide.current = {
      over: at => { if (!busy) mark(find(at)); },
      lift: at => {
        const did = at && !busy ? find(at) : undefined;
        if (did) void select(did); else mark(undefined);
      },
    };
    return () => { slide.current = null; };
  });

  // a finger that comes down with the menu already up lands on the backdrop, and can slide from there too
  const letGo = () => { if (spot.current && !busy) void select(spot.current); else close(); };

  const small = { color: theme.muted, fontSize: 14 * theme.scale };
  return <View accessibilityViewIsModal onAccessibilityEscape={close} style={StyleSheet.absoluteFill}>
    <Animated.View style={[StyleSheet.absoluteFill, { opacity: shown }]}>
      <Pressable accessibilityRole="button" accessibilityLabel="Close your accounts" onPress={letGo}
        onTouchMove={event => slide.current?.over(touchPoint(event))} onTouchCancel={() => slide.current?.lift()}
        style={[StyleSheet.absoluteFill, { backgroundColor: theme.dark ? '#00000080' : '#0000003d' }]} />
    </Animated.View>
    <Animated.View style={{ position: 'absolute', right: SIDE, bottom: clear, width: across, maxHeight: height - clear - insets.top - 8, padding: PAD,
      backgroundColor: theme.surface, borderRadius: 20, opacity: shown, transformOrigin: 'bottom right',
      transform: [{ scale: shown.interpolate({ inputRange: [0, 1], outputRange: [0.86, 1] }) }],
      boxShadow: theme.dark ? '0px 16px 40px #000000c0' : '0px 16px 40px #00000033' }}>
      <ScrollView ref={list} bounces={false} keyboardShouldPersistTaps="handled" scrollEventThrottle={16} style={{ flexGrow: 0 }}
        onLayout={event => { measured.tall = event.nativeEvent.layout.height; }}
        onScroll={event => { measured.scrolled = event.nativeEvent.contentOffset.y; }}
        onContentSizeChange={() => list.current?.scrollToEnd({ animated: false })}>
        <Pressable accessibilityRole="button" accessibilityLabel="add account or sign out" onPress={() => more({})}
          style={({ pressed }) => [styles.row, { backgroundColor: pressed ? theme.hover : 'transparent' }]}>
          <View style={styles.slot}><Users size={20} color={theme.muted} /></View>
          <Text style={{ flex: 1, color: theme.text, fontSize: 16 * theme.scale }}>add account or sign out</Text>
        </Pressable>
        <View style={{ height: StyleSheet.hairlineWidth, marginVertical: 4, marginHorizontal: 10, backgroundColor: theme.hairline }} />
        {rows.map(item => {
          const name = named(item);
          const detail = !item.signedIn ? 'signed out here' : item.handle && name !== item.handle && name !== '@' + item.handle ? '@' + item.handle : undefined;
          return <Pressable key={item.did} ref={item.did === last ? nearest : undefined} accessibilityRole="button" disabled={!!busy}
            accessibilityLabel={item.signedIn ? `switch to ${name}` : `${name}, signed out here`} accessibilityState={{ busy: busy === item.did }}
            onLayout={event => { const { y, height: tall } = event.nativeEvent.layout; measured.rows.set(item.did, { y, height: tall }); }}
            onPress={() => { if (item.signedIn) void select(item.did); else more({ listed: true }); }}
            style={({ pressed }) => [styles.row, { backgroundColor: pressed || under === item.did ? theme.hover : 'transparent' }]}>
            <View style={{ opacity: item.signedIn ? 1 : 0.5 }}><Cover round uri={faces[item.did]?.avatar} size={36} /></View>
            <View style={{ flex: 1, minWidth: 0 }}>
              <Text numberOfLines={large ? undefined : 1} style={{ color: item.signedIn ? theme.text : theme.muted, fontSize: 16 * theme.scale, fontWeight: '700' }}>{name}</Text>
              {detail && <Text numberOfLines={large ? undefined : 1} style={small}>{detail}</Text>}
            </View>
            {busy === item.did && <ActivityIndicator color={theme.accent} />}
          </Pressable>;
        })}
      </ScrollView>
    </Animated.View>
  </View>;
}

const styles = StyleSheet.create({
  row: { minHeight: 54, flexDirection: 'row', alignItems: 'center', gap: 12, paddingHorizontal: 10, paddingVertical: 7, borderRadius: 14 },
  slot: { width: 36, alignItems: 'center' },
});
