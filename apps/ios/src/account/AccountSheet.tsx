import { sayFailure } from '@plyr/next-core/plain-error';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { router } from 'expo-router';
import { Pressable, StyleSheet, View } from 'react-native';
import { addAccount, forgetAccount, login, otherAccounts, signInCancelled, signOutEverywhere, signOutHere, switchAccount, SwitchError, useAuth, type OtherAccount } from '../auth';
import { useAppearance } from '../appearance';
import { Cover } from '../CatalogPieces';
import { AccountPicker } from '../AccountPicker';
import { Action } from '../controls';
import { CaretDown, Plus, SignOut, Users, X, type Icon } from '../icons';
import { Sheet } from '../Sheet';
import { Text } from '../Text';
import { toast } from '../toast';
import { forgetFace, forgetFaces, useFaces } from './faces';
import { useSignInPreview } from '../use-sign-in-preview';

/** A switch that didn't happen, and why when it's known. */
export type FailedSwitch = { did: string; reason?: SwitchError['reason'] };

/** The you page's account sheet: the other accounts on this phone, adding one, signing out. Same as the web sidebar menu. It can open with them `listed`, and say which switch `failed`. */
export function AccountSheet({ close, listed = false, failed }: { close: () => void; listed?: boolean; failed?: FailedSwitch }) {
  const theme = useAppearance();
  const auth = useAuth();
  const [others, setOthers] = useState<OtherAccount[]>(() => without(otherAccounts(), failed));
  const [switching, setSwitching] = useState(listed);
  const [adding, setAdding] = useState(false);
  const [leaving, setLeaving] = useState(false);
  const [busy, setBusy] = useState(false);
  const [handle, setHandle] = useState('');
  const addHost = useSignInPreview(handle.trim().replace(/^at:\/\//, '').replace(/^@/, ''))?.sign_in_host;
  const [addFailure, setAddFailure] = useState('');
  const faces = useFaces([...(auth.did ? [auth.did] : []), ...others.map(item => item.did)]);
  const named = (target: { did: string; handle: string | null }) => faces[target.did]?.name || (target.handle ? '@' + target.handle : 'that account');
  const said = (did: string, reason: FailedSwitch['reason']) => {
    const name = named(others.find(item => item.did === did) ?? { did, handle: null });
    return reason === 'signed-out' ? `${name} is signed out here. sign in again, or remove it.`
      : reason === 'unreachable' ? `couldn’t reach ${name}’s account host. try again.`
      : `couldn’t switch to ${name}. try again.`;
  };
  const [failure, setFailure] = useState(() => failed && { did: failed.did, message: said(failed.did, failed.reason) });
  const account = useRef(auth.did);
  useEffect(() => {
    if (account.current === auth.did) return;
    account.current = auth.did;
    setOthers(otherAccounts());
    setFailure(undefined);
  }, [auth.did]);
  const me = auth.did ? named({ did: auth.did, handle: auth.handle }) : '';
  const next = others.find(item => item.signedIn);
  const small = (size: number, color = theme.muted) => ({ color, fontSize: size * theme.scale });

  async function select(target: OtherAccount) {
    setBusy(true);
    setFailure(undefined);
    try {
      await switchAccount(target.did);
      close();
    } catch (error) {
      const reason = error instanceof SwitchError ? error.reason : undefined;
      setOthers(current => without(current, { did: target.did, reason }));
      setFailure({ did: target.did, message: said(target.did, reason) });
    } finally { setBusy(false); }
  }

  async function signIn(target: OtherAccount) {
    setBusy(true);
    setFailure(undefined);
    try { await login(target.handle ?? target.did); close(); }
    catch (error) { if (!signInCancelled(error)) setFailure({ did: target.did, message: sayFailure(error, `couldn’t sign in to ${named(target)}. try again.`) }); }
    finally { setBusy(false); }
  }

  async function remove(target: OtherAccount) {
    setOthers(current => current.filter(item => item.did !== target.did));
    if (failure?.did === target.did) setFailure(undefined);
    forgetFace(target.did);
    await forgetAccount(target.did);
  }

  async function add() {
    const identifier = handle.trim().replace(/^at:\/\//, '').replace(/^@/, '');
    if (!identifier || busy) return;
    setBusy(true);
    setAddFailure('');
    try { await addAccount(identifier); close(); }
    catch (error) { if (!signInCancelled(error)) setAddFailure(sayFailure(error, 'couldn’t sign in to that account. check the handle and try again.')); }
    finally { setBusy(false); }
  }

  async function signOutOfThis() {
    const was = me;
    const leavingDid = auth.did;
    setBusy(true);
    const still = await signOutHere().catch(() => false);
    if (leavingDid) forgetFace(leavingDid);
    close();
    if (still) toast.success(`signed out of ${was}`);
  }

  async function signOutOfAll() {
    setBusy(true);
    await signOutEverywhere().catch(() => undefined);
    forgetFaces();
    close();
  }

  const addForm = <View style={{ gap: 8, paddingHorizontal: 12, paddingVertical: 8 }}>
    <AccountPicker label="add account" value={handle} change={value => { setHandle(value); setAddFailure(''); }} disabled={busy} autoFocus submit={() => void add()} />
    <Action primary label={busy ? (addHost ? 'taking you to ' + addHost + '…' : 'continue') : addHost ? 'continue at ' + addHost : 'continue'} disabled={busy || !handle.trim()} onPress={() => void add()} />
    {!!addFailure && <Text role="alert" style={small(14, theme.danger)}>{addFailure}</Text>}
    <Pressable accessibilityRole="link" accessibilityLabel="create an account" hitSlop={8} style={{ minHeight: 44, justifyContent: 'center' }}
      onPress={() => { close(); router.push({ pathname: '/login', params: { create: '1', return_to: '/portal' } }); }}>
      <Text style={[small(14, theme.accent), { fontWeight: '700' }]}>create an account</Text>
    </Pressable>
  </View>;
  const addRow = adding ? addForm : <Row icon={Plus} label="add account" onPress={() => { setAdding(true); setAddFailure(''); }} />;

  return <Sheet title="your accounts" close={close}>
    <View style={{ gap: 2 }}>
      {others.length > 0 ? <>
        <Row icon={Users} label="switch account" expanded={switching} onPress={() => setSwitching(!switching)}
          trailing={<View style={{ flexDirection: 'row' }}>{others.slice(0, 3).map((item, index) =>
            <View key={item.did} style={{ marginLeft: index ? -6 : 0, borderRadius: 11, borderWidth: 2, borderColor: theme.background, opacity: item.signedIn ? 1 : 0.5 }}>
              <Cover round uri={faces[item.did]?.avatar} size={18} />
            </View>)}</View>} />
        {switching && <Nested>
          {others.map(item => <View key={item.did}>
            {item.signedIn
              ? <Person avatar={faces[item.did]?.avatar} name={named(item)} detail={item.handle && faces[item.did]?.name ? '@' + item.handle : undefined}
                  label={`switch to ${named(item)}`} disabled={busy} onPress={() => void select(item)} />
              : <View style={styles.row}>
                  <View style={{ opacity: 0.5 }}><Cover round uri={faces[item.did]?.avatar} size={40} /></View>
                  <View style={{ flex: 1, minWidth: 0 }}>
                    <Text numberOfLines={1} style={[small(17, theme.muted), { fontWeight: '700' }]}>{named(item)}</Text>
                    <Text style={small(14)}>signed out here</Text>
                  </View>
                  <Pressable accessibilityRole="button" accessibilityLabel={`sign in to ${named(item)}`} disabled={busy} onPress={() => void signIn(item)}
                    style={{ minHeight: 44, paddingHorizontal: 6, justifyContent: 'center' }}>
                    <Text style={[small(15, theme.accent), { fontWeight: '700' }]}>sign in</Text>
                  </Pressable>
                  <Pressable accessibilityRole="button" accessibilityLabel={`remove ${named(item)} from this phone`} disabled={busy} onPress={() => void remove(item)}
                    style={{ width: 44, height: 44, alignItems: 'center', justifyContent: 'center' }}><X size={16} color={theme.muted} /></Pressable>
                </View>}
            {failure?.did === item.did && <Text role="alert" style={[small(14, theme.danger), { paddingHorizontal: 12 }]}>{failure.message}</Text>}
          </View>)}
          {addRow}
        </Nested>}
      </> : addRow}
      <Row icon={SignOut} label="sign out" danger disabled={busy} expanded={others.length ? leaving : undefined}
        onPress={() => { if (others.length) setLeaving(!leaving); else void signOutOfThis(); }} />
      {leaving && <Nested>
        <Person avatar={auth.did ? faces[auth.did]?.avatar : undefined} name={`sign out of ${me}`} danger disabled={busy}
          detail={next ? `you’ll keep going as ${named(next)}` : undefined} onPress={() => void signOutOfThis()} />
        <Person avatar={undefined} name="sign out of every account" detail="on this phone" danger disabled={busy} onPress={() => void signOutOfAll()} />
      </Nested>}
    </View>
  </Sheet>;
}

const without = (accounts: OtherAccount[], failed?: FailedSwitch) => failed?.reason !== 'signed-out' ? accounts
  : accounts.map(item => item.did === failed.did ? { ...item, signedIn: false } : item);

function Row({ icon: Glyph, label, onPress, expanded, trailing, danger, disabled }: {
  icon: Icon; label: string; onPress: () => void; expanded?: boolean; trailing?: ReactNode; danger?: boolean; disabled?: boolean;
}) {
  const theme = useAppearance();
  const color = danger ? theme.danger : theme.text;
  return <Pressable accessibilityRole="button" accessibilityLabel={label} accessibilityState={{ expanded, disabled }} disabled={disabled} onPress={onPress}
    style={({ pressed }) => [styles.row, { backgroundColor: pressed || expanded ? theme.surface : 'transparent' }]}>
    <View style={styles.slot}><Glyph size={22} color={danger ? theme.danger : theme.muted} /></View>
    <Text style={{ flex: 1, color, fontSize: 17 * theme.scale }}>{label}</Text>
    {trailing}
    {expanded !== undefined && <CaretDown size={16} color={theme.muted} strokeWidth={2.4} style={{ transform: [{ rotate: expanded ? '180deg' : '0deg' }] }} />}
  </Pressable>;
}

function Person({ avatar, name, detail, label, onPress, danger, disabled }: {
  avatar?: string; name: string; detail?: string; label?: string; onPress: () => void; danger?: boolean; disabled?: boolean;
}) {
  const theme = useAppearance();
  return <Pressable accessibilityRole="button" accessibilityLabel={label ?? name} disabled={disabled} onPress={onPress}
    style={({ pressed }) => [styles.row, { backgroundColor: pressed ? theme.surface : 'transparent' }]}>
    <Cover round uri={avatar} size={40} />
    <View style={{ flex: 1, minWidth: 0 }}>
      <Text numberOfLines={1} style={{ color: danger ? theme.danger : theme.text, fontSize: 17 * theme.scale, fontWeight: '700' }}>{name}</Text>
      {detail && <Text numberOfLines={1} style={{ color: theme.muted, fontSize: 14 * theme.scale }}>{detail}</Text>}
    </View>
  </Pressable>;
}

function Nested({ children }: { children: ReactNode }) {
  const theme = useAppearance();
  return <View style={{ gap: 2, marginLeft: 12, paddingLeft: 4, borderLeftWidth: 2, borderColor: theme.border }}>{children}</View>;
}

const styles = StyleSheet.create({
  row: { minHeight: 56, flexDirection: 'row', alignItems: 'center', gap: 14, paddingHorizontal: 12, paddingVertical: 8, borderRadius: 11 },
  slot: { width: 40, alignItems: 'center' },
});
