import { sayFailure } from '@plyr/next-core/plain-error';
import { Link, router, useLocalSearchParams, useNavigation, useRoute } from 'expo-router';
import { useEffect, useRef, useState } from 'react';
import { Pressable, useWindowDimensions, View } from 'react-native';
import { useAppearance } from './appearance';
import { Cover } from './CatalogPieces';
import { Text } from './Text';
import { createAccount, login, signInCancelled, useAuth } from './auth';
import { Action, Copy, Page } from './controls';
import { takeOut } from './leave-stack';
import { returnPath } from './return-path';
import { AccountPicker } from './AccountPicker';
import { useSignInPreview } from './use-sign-in-preview';
import { ACCOUNT_HOSTS, createAccountCopy, signInCopy } from '@plyr/next-core/account-hosts';

export default function Login() {
  const auth = useAuth();
  const { deviceOnly, return_to, create } = useLocalSearchParams<{ deviceOnly?: string; return_to?: string; create?: string }>();
  const intent = returnPath(return_to);
  // drawn inside another page (you, get paid), signing in turns that page into itself where it stands; only the sign-in page has somewhere to go
  const navigation = useNavigation();
  const route = useRoute();
  const ownPage = route.name === 'login';
  const left = useRef(false);
  const takeOutOfStack = () => {
    const action = takeOut(navigation.getState(), route.key);
    if (!action) return;
    navigation.setOptions({ animation: 'none' });
    navigation.dispatch(action);
  };
  const finish = () => {
    if (!ownPage || left.current) return;
    left.current = true;
    if (navigation.isFocused()) router.replace(intent ?? '/portal');
    else takeOutOfStack();
  };
  // going to another tab leaves this page behind in the tab it was opened in. blur comes before the other tab is on screen,
  // so it waits for that: taken out at once, the page under it shows through for a moment
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const away = navigation.addListener('blur', () => { if (left.current) timer = setTimeout(takeOutOfStack, 500); });
    const back = navigation.addListener('focus', () => { clearTimeout(timer); if (left.current) takeOutOfStack(); });
    return () => { clearTimeout(timer); away(); back(); };
  }, [navigation, route.key]);
  const theme = useAppearance();
  // the app's own text size and the phone's
  const bigger = theme.scale * useWindowDimensions().fontScale > 1;
  const [typing, setTyping] = useState(false);
  const [refocus, setRefocus] = useState(false);
  const [creating, setCreating] = useState(create === '1');
  const [handle, setHandle] = useState('');
  const [provider, setProvider] = useState<(typeof ACCOUNT_HOSTS)[number]>(ACCOUNT_HOSTS[0]);
  const [error, setError] = useState<string>();
  const [busy, setBusy] = useState(false);
  const [slow, setSlow] = useState(false);
  const pending = useRef(false);
  const identifier = handle.trim().replace(/^at:\/\//, '').replace(/^@/, '');
  const preview = useSignInPreview(identifier, !creating);
  // signed in already, this screen is for signing in again (a permission this session doesn't have)
  const again = !!auth.did;
  const prefilled = useRef(false);
  useEffect(() => {
    if (!again || prefilled.current || !auth.handle) return;
    prefilled.current = true;
    setHandle(current => current || auth.handle || '');
  }, [again, auth.handle]);
  // a different account after the screen settled (a restore that finished late) leaves nothing to sign in for
  const arrivedAs = useRef<string | null | undefined>(undefined);
  useEffect(() => {
    if (!auth.ready || pending.current) return;
    if (arrivedAs.current === undefined) { arrivedAs.current = auth.did; return; }
    if (auth.did && auth.did !== arrivedAs.current) finish();
  }, [auth.ready, auth.did]);

  useEffect(() => {
    if (!busy) return;
    const timer = setTimeout(() => setSlow(true), 4000);
    return () => clearTimeout(timer);
  }, [busy]);

  function updateHandle(value: string) {
    setHandle(value);
    setError(undefined);
  }

  async function submit(localOnly = deviceOnly === 'true') {
    if (pending.current || (!creating && !identifier)) return;
    pending.current = true;
    left.current = false;
    setBusy(true);
    setSlow(false);
    setError(undefined);
    try {
      const destination = typeof intent === 'string' ? intent : undefined;
      if (creating) await createAccount(provider.url, destination);
      else await login(identifier, localOnly, destination);
      finish();
    } catch (failure) {
      if (!signInCancelled(failure)) setError(sayFailure(failure, creating ? 'could not reach that host. try again.' : 'could not sign in. check your handle and try again.'));
    } finally {
      pending.current = false;
      setBusy(false);
    }
  }

  const host = creating ? provider.name : preview?.sign_in_host;
  const small = { color: theme.faint, fontSize: 13 * theme.scale, lineHeight: 18 * theme.scale, fontFamily: theme.fontFamily } as const;
  const link = { color: theme.accent, fontWeight: '700', fontFamily: theme.fontFamily } as const;
  // the field's own label style, so the chip and the field swap without anything moving
  const label = { color: theme.text, fontSize: 15 * theme.scale, lineHeight: 22 * theme.scale, fontFamily: theme.fontFamily } as const;
  const switchTo = (next: boolean) => { setCreating(next); setTyping(false); setError(undefined); };
  const foot = (words: readonly [string, string], next: boolean) => <View style={{ borderTopWidth: 1, borderColor: theme.hairline, marginHorizontal: -22, marginBottom: -22, paddingHorizontal: 16, flexDirection: 'row', justifyContent: 'center', alignItems: 'center', flexWrap: 'wrap', paddingTop: theme.large ? 12 : 0 }}>
    <Text style={{ ...small, flexShrink: 1, textAlign: 'center' }}>{words[0]} </Text>
    <Pressable accessibilityRole="button" disabled={busy} onPress={() => switchTo(next)} style={{ minHeight: 48, justifyContent: 'center', paddingHorizontal: 4 }}>
      <Text style={{ ...small, ...link }}>{words[1]}</Text>
    </Pressable>
  </View>;
  return <Page>
    <View style={{ backgroundColor: theme.surface, borderWidth: 1, borderColor: theme.hairline, borderRadius: 16, padding: 22, gap: 18, marginTop: 8 }}>
      <View style={{ alignItems: 'center', gap: 4 }}>
        <Text accessibilityElementsHidden importantForAccessibility="no" style={{ color: theme.accent, fontSize: 30 * theme.scale, lineHeight: 34 * theme.scale }}>✻</Text>
        <Text accessibilityRole="header" aria-level={1} style={{ color: theme.text, fontSize: 26 * theme.scale, fontFamily: theme.fontFamily, fontWeight: '700', textAlign: 'center' }}>
          {creating ? 'join plyr.fm' : again ? 'sign in again' : 'sign in to plyr.fm'}</Text>
      </View>
      {again && !creating && <Copy>you're signed in{auth.handle ? ` as @${auth.handle}` : ''}. signing in again updates what plyr.fm is allowed to do for you.</Copy>}
      {creating ? <View style={{ gap: 8 }}>
        <Text style={label}>{createAccountCopy.label}</Text>
        {ACCOUNT_HOSTS.map(item => {
          const chosen = item.url === provider.url;
          return <Pressable key={item.url} accessibilityRole="radio" accessibilityState={{ checked: chosen, disabled: busy }} disabled={busy} onPress={() => setProvider(item)}
            style={{ flexDirection: 'row', alignItems: 'center', gap: 12, minHeight: 56, paddingHorizontal: 14, borderRadius: 12, borderWidth: chosen ? 1.5 : 1, borderColor: chosen ? theme.accent : theme.hairline }}>
            <View style={{ width: 18, height: 18, borderRadius: 9, borderWidth: 2, borderColor: chosen ? theme.accent : theme.border, alignItems: 'center', justifyContent: 'center' }}>
              {chosen && <View style={{ width: 8, height: 8, borderRadius: 4, backgroundColor: theme.accent }} />}
            </View>
            <View style={{ flex: 1 }}>
              <Text style={{ color: theme.text, fontWeight: '700', fontSize: 15 * theme.scale, fontFamily: theme.fontFamily }}>{item.name}</Text>
              {item.description && <Text style={small}>{item.info_url ? <Link href={item.info_url} style={{ color: theme.faint, textDecorationLine: 'underline' }}>{item.description}</Link> : item.description}</Text>}
            </View>
          </Pressable>;
        })}
        <Text style={small}>{createAccountCopy.hint}</Text>
      </View> : <View style={{ gap: 8 }}>
        {preview && !typing
          ? <View style={{ gap: 6 }}>
            <Text style={label}>{signInCopy.field}</Text>
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 12, minHeight: 48, paddingLeft: 8, borderRadius: 8, borderWidth: 1, borderColor: theme.line, backgroundColor: theme.background }}>
              <Cover round uri={preview.avatar_url} size={32} />
              <View style={{ flex: 1, minWidth: 0 }}>
                <Text numberOfLines={1} style={{ color: theme.text, fontWeight: '700', fontSize: 15 * theme.scale, fontFamily: theme.fontFamily }}>{preview.display_name || '@' + preview.handle}</Text>
                {!!preview.display_name && <Text numberOfLines={1} style={small}>@{preview.handle}</Text>}
              </View>
              {!busy && <Pressable accessibilityRole="button" accessibilityLabel="not you? use another handle" onPress={() => { setRefocus(true); updateHandle(''); }} style={{ minHeight: 48, justifyContent: 'center', paddingHorizontal: 12 }}>
                <Text style={{ ...small, ...link, fontSize: 14 * theme.scale }}>not you?</Text>
              </Pressable>}
            </View>
          </View>
          : <AccountPicker label={signInCopy.field} value={handle} disabled={busy} quiet={!!preview} change={updateHandle} onFocusChange={setTyping} autoFocus={refocus} submit={() => void submit()} />}
        {!again && <Text style={small}>works with Bluesky, Blacksky, and more</Text>}
        {deviceOnly === 'true' && <Copy>preferences will stay on this device for this sign-in.</Copy>}
      </View>}
      <View style={{ gap: 8 }}>
        <Action primary label={busy ? (host ? 'taking you to ' + host + '…' : 'redirecting…') : host ? 'continue at ' + host : 'sign in'}
          onPress={() => void submit()} disabled={busy || (!creating && !identifier)} />
        {(busy && slow || creating || !!host) && <Text style={{ ...small, textAlign: 'center' }}>
          {busy && slow ? 'still connecting. some servers take a few seconds.' : creating ? signInCopy.comeBack : signInCopy.password}</Text>}
      </View>
      {(error || (!creating && auth.error)) && <Copy live>{error || auth.error}</Copy>}
      {!creating && (error || auth.scopeRejected) && <Action label="keep settings on this device" onPress={() => void submit(true)}
        disabled={busy || !identifier} />}
      {creating ? foot(signInCopy.haveOne, false) : !again && foot(signInCopy.newHere, true)}
    </View>
    {/* one line at the default size; larger text wraps rather than shrinking legal words below the rest */}
    <Text numberOfLines={bigger ? undefined : 1} adjustsFontSizeToFit={!bigger} minimumFontScale={0.85} lineBreakStrategyIOS="push-out" style={{ ...small, fontSize: 12.5 * theme.scale, textAlign: 'center' }}>
      by {creating ? 'joining' : 'signing in'} you agree to the <Link href="https://plyr.fm/terms" style={{ color: theme.muted, textDecorationLine: 'underline' }}>terms</Link> and <Link href="https://plyr.fm/privacy" style={{ color: theme.muted, textDecorationLine: 'underline' }}>privacy policy</Link>
    </Text>
  </Page>;
}
