import { useEffect, useState, useSyncExternalStore } from 'react';
import { AppState, Modal, Pressable, ScrollView, StyleSheet, View } from 'react-native';
import { SafeAreaProvider, SafeAreaView } from 'react-native-safe-area-context';
import { createTermsStore, termsCopy, termsTransport } from '@plyr/next-core/terms';
import { getAuth, subscribeAuth } from './auth-state';
import { signOutHere } from './auth';
import { JAM_COORDINATOR_URL, JAM_JOIN_METHOD, JAM_SERVICE_AUDIENCE } from './auth-config';
import { useAppearance } from './appearance';
import { InlineLink } from './controls';
import { Text } from './Text';

const store = createTermsStore({
  getAuth, subscribeAuth,
  transport: (agent, signal) => termsTransport(agent, { JAM_COORDINATOR_URL, JAM_JOIN_METHOD, JAM_SERVICE_AUDIENCE }, 'ios', signal)
});

/**
 * Covers the app until the signed-in account accepts the current terms or signs out. Checked on sign-in, on
 * account switches and whenever the app comes back to the foreground. Mount once, at the root.
 */
export function TermsHost() {
  const theme = useAppearance();
  const terms = useSyncExternalStore(store.subscribe, () => store.snapshot, () => store.snapshot);
  const [leaving, setLeaving] = useState(false);
  useEffect(() => {
    void store.check();
    const back = AppState.addEventListener('change', state => { if (state === 'active') void store.check(); });
    return () => back.remove();
  }, []);
  if (!terms.ask) return null;
  const copy = termsCopy[terms.ask];
  const busy = terms.busy || leaving;
  const words = (color: string, size = 16) => ({ color, fontFamily: theme.fontFamily, fontSize: size * theme.scale, lineHeight: size * 1.4 * theme.scale });
  return <Modal transparent visible animationType={theme.reduceMotion ? 'none' : 'fade'} accessibilityLabel={copy.title} onRequestClose={() => {}}>
    <SafeAreaProvider>
      <View style={[StyleSheet.absoluteFill, styles.scrim]} />
      <View style={styles.bottom}>
        <SafeAreaView edges={['bottom']} accessibilityViewIsModal style={[styles.panel, { backgroundColor: theme.surface, borderColor: theme.line }]}>
          <ScrollView bounces={false} contentContainerStyle={{ gap: 14 }}>
            <View style={{ gap: 4 }}>
              <Text accessibilityRole="header" style={{ color: theme.text, fontFamily: theme.fontFamily, fontSize: 24 * theme.scale, fontWeight: '800' }}>{copy.title}</Text>
              <Text style={words(theme.muted, 15)}>{copy.lead}</Text>
            </View>
            <View style={{ gap: 10 }}>
              {copy.points.map(point => <View key={point} style={{ flexDirection: 'row', gap: 10 }}>
                <View style={[styles.dot, { backgroundColor: theme.accent, marginTop: 8 * theme.scale }]} />
                <Text style={[words(theme.text), { flex: 1 }]}>{point}</Text>
              </View>)}
            </View>
            <Text style={words(theme.muted, 15)}>read the full <InlineLink href="https://plyr.fm/terms">terms</InlineLink> and <InlineLink href="https://plyr.fm/privacy">privacy policy</InlineLink></Text>
            {terms.error && <Text accessibilityLiveRegion="polite" style={words(theme.text, 15)}>{terms.error}</Text>}
            <Pressable accessibilityRole="button" accessibilityLabel={copy.accept} accessibilityState={{ disabled: busy, busy: terms.busy }} disabled={busy} onPress={() => void store.accept()}
              style={({ pressed }) => [styles.accept, { backgroundColor: theme.accent, opacity: busy ? 0.6 : pressed ? 0.85 : 1 }]}>
              <Text style={{ color: theme.onAccent, fontFamily: theme.fontFamily, fontSize: 17 * theme.scale, fontWeight: '700' }}>{terms.busy ? 'saving…' : copy.accept}</Text>
            </Pressable>
            <Pressable accessibilityRole="button" accessibilityLabel="sign out" disabled={busy} hitSlop={6}
              onPress={() => { setLeaving(true); void signOutHere().catch(() => false).finally(() => setLeaving(false)); }}
              style={({ pressed }) => [styles.out, { backgroundColor: pressed ? theme.hover : 'transparent' }]}>
              <Text style={{ color: theme.muted, fontFamily: theme.fontFamily, fontSize: 16 * theme.scale, fontWeight: '700' }}>sign out</Text>
            </Pressable>
          </ScrollView>
        </SafeAreaView>
      </View>
    </SafeAreaProvider>
  </Modal>;
}

const styles = StyleSheet.create({
  scrim: { backgroundColor: 'rgba(0,0,0,0.6)' },
  bottom: { flex: 1, justifyContent: 'flex-end', alignItems: 'center' },
  panel: { width: '100%', maxWidth: 520, maxHeight: '90%', borderTopLeftRadius: 22, borderTopRightRadius: 22, borderWidth: StyleSheet.hairlineWidth, borderBottomWidth: 0, paddingHorizontal: 22, paddingTop: 22, paddingBottom: 12 },
  dot: { width: 7, height: 7, borderRadius: 4 },
  accept: { minHeight: 50, borderRadius: 25, alignItems: 'center', justifyContent: 'center', marginTop: 6 },
  out: { minHeight: 44, borderRadius: 22, alignItems: 'center', justifyContent: 'center' }
});
