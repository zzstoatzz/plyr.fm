import { useState } from 'react';
import { Pressable, View } from 'react-native';
import { randomUUID } from 'expo-crypto';
import * as Haptics from 'expo-haptics';
import type { Href } from 'expo-router';
import { whoCanJoin, type JamGuest } from '@plyr/next-core/jam-hosting';
import { NEW_JAMS_RECORD } from '@plyr/next-core/jam-records';
import { sayFailure } from '@plyr/next-core/plain-error';
import { resolveHandle } from '@plyr/next-core/auth-state';
import { AccountPicker } from '../AccountPicker';
import { useAppearance } from '../appearance';
import { login, signInCancelled, useAuth } from '../auth';
import type { Did } from '../auth-state';
import { useFaces } from '../account/faces';
import { Cover } from '../CatalogPieces';
import { Action, Copy } from '../controls';
import { LinkSimple } from '../icons';
import { usePlayback, usePlaybackClock } from '../playback';
import { shareLink } from '../ShareLink';
import { Text } from '../Text';
import { toast } from '../toast';
import { inviteToJam, openJam, startJam, useHostedJam } from './session';

const isDid = (value: unknown): value is Did => typeof value === 'string' && /^did:(plc|web):[^/?#~\s]+$/.test(value);
const buzz = (played: Promise<void>) => { void played.catch(() => {}); };

/** Starting, sharing and leaving a jam: the sheet's content, and the jam page's once you're in. */
export function JamPanel({ adding, setAdding, returnTo, navigate, left }: {
  /** a live jam opens on sending its link; letting people in is a step away */
  adding: boolean; setAdding(value: boolean): void;
  returnTo: string; navigate(target: Href): void; left?(): void;
}) {
  const theme = useAppearance();
  const auth = useAuth();
  const player = usePlayback();
  const clock = usePlaybackClock();
  const [handle, setHandle] = useState('');
  const [busy, setBusy] = useState(false);
  // the person just picked, shown while they are being let in
  const [picked, setPicked] = useState<JamGuest>();
  const { jam } = player;
  const hosting = !!jam && jam.host === auth.did;
  const mine = useHostedJam(hosting ? jam : undefined);
  const faces = useFaces(jam && !hosting ? [jam.host] : []);

  async function run(action: () => Promise<unknown>, failed: string) {
    if (busy) return;
    setBusy(true);
    try { await action(); }
    catch (error) {
      if (signInCancelled(error)) return;
      buzz(Haptics.notificationAsync(Haptics.NotificationFeedbackType.Warning));
      toast.error(sayFailure(error, failed));
    } finally { setBusy(false); setPicked(undefined); }
  }

  function invite(guest: JamGuest) {
    if (busy) return;
    buzz(Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light));
    setPicked(guest);
    setHandle('');
    void run(async () => {
      try { await (jam ? inviteToJam(jam.key, guest) : startJam(player, clock, randomUUID(), { guest })); }
      catch (error) { setHandle(guest.handle); throw error; }
      buzz(Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success));
      setAdding(false);
    }, `couldn’t invite ${guest.name}. try again.`);
  }

  function setPublic(open: boolean) {
    void run(async () => {
      if (jam) await openJam(jam.key, open);
      else await startJam(player, clock, randomUUID(), { open });
      buzz(Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success));
      setAdding(false);
    }, jam ? 'couldn’t change who can join. try again.' : 'couldn’t start the jam. try again.');
  }

  async function typed() {
    const name = handle.trim().replace(/^@/, '');
    if (!name || busy) return;
    const did = isDid(name) ? name : await resolveHandle(name).catch(() => undefined);
    if (!isDid(did)) { toast.error('couldn’t find that account. check the handle.'); return; }
    invite({ did, name: '@' + name, handle: name });
  }

  if (!auth.did) return <View style={{ gap: 12 }}>
    <Copy>hear the same thing at the same time.</Copy>
    <Action primary label="sign in to start a jam" onPress={() => navigate({ pathname: '/login', params: { return_to: returnTo } })} />
  </View>;
  if (!auth.jamSpace || !jam && NEW_JAMS_RECORD && !auth.jamRecords) return <View style={{ gap: 12 }}>
    <Copy>allow plyr.fm to create and join jams with this account.</Copy>
    <Action primary label="allow jams" disabled={busy} onPress={() => void run(() => login(auth.did!, false, returnTo), 'couldn’t open sign-in. try again.')} />
  </View>;

  if (!jam || adding) return <View style={{ gap: 8 }}>
    <AccountPicker plain label="invite someone" value={handle} change={setHandle} disabled={busy} submit={() => void typed()}
      onPick={actor => { if (isDid(actor.did)) invite({ did: actor.did, name: actor.displayName || '@' + actor.handle, handle: actor.handle, avatar: actor.avatar }); }} />
    {picked ? <View accessibilityLiveRegion="polite" style={rowStyle}>
      <Cover round uri={picked.avatar} size={40} />
      <Text numberOfLines={1} style={{ flex: 1, color: theme.text, fontSize: 16 * theme.scale, fontWeight: '600' }}>inviting {picked.name}…</Text>
    </View> : !handle.trim() && <Pressable accessibilityRole="button" accessibilityState={{ disabled: busy }} disabled={busy} onPress={() => setPublic(!mine?.open)}
      style={({ pressed }) => [rowStyle, { backgroundColor: pressed ? theme.hover : 'transparent' }]}>
      <View style={{ width: 40, height: 40, borderRadius: 20, alignItems: 'center', justifyContent: 'center', backgroundColor: theme.hover }}><LinkSimple size={19} color={theme.text} /></View>
      <Text style={{ flex: 1, color: theme.text, fontSize: 16 * theme.scale, fontWeight: '600' }}>
        {busy ? 'one moment…' : !jam ? 'start a public jam' : mine?.open ? 'make it invite only' : 'let anyone with the link join'}</Text>
    </Pressable>}
  </View>;

  const shown = !hosting ? [{ did: jam.host, avatar: faces[jam.host]?.avatar }] : mine && !mine.open ? mine.guests.slice(0, 4) : [];
  const quiet = { color: theme.muted, fontSize: 15 * theme.scale };
  return <View style={{ gap: 12 }}>
    <View style={{ minHeight: 44, flexDirection: 'row', alignItems: 'center', gap: 12 }}>
      {shown.length > 0 && <View style={{ flexDirection: 'row' }} aria-hidden>{shown.map((person, index) =>
        <View key={person.did} style={{ marginLeft: index ? -12 : 0, borderRadius: 22, borderWidth: 2, borderColor: theme.surface }}><Cover round uri={person.avatar} size={40} /></View>)}</View>}
      <Text accessibilityLiveRegion="polite" style={{ flex: 1, color: theme.muted, fontSize: 16 * theme.scale }}>
        {!jam.state ? hosting ? 'starting the jam…' : 'joining the jam…' : mine ? whoCanJoin(mine) : `${faces[jam.host]?.name ?? 'the host'} is hosting`}</Text>
    </View>
    {!!jam.error && <Copy live>{jam.error}</Copy>}
    {hosting && <Action primary label="send the link" disabled={!jam.state} onPress={() => void shareLink(`/jam/${encodeURIComponent(`${jam.host}~${jam.key}`)}`)} />}
    <View style={{ flexDirection: 'row', justifyContent: 'space-between' }}>
      {hosting && <Pressable accessibilityRole="button" onPress={() => setAdding(true)} style={quietButton}><Text style={quiet}>invite someone</Text></Pressable>}
      <Pressable accessibilityRole="button" onPress={() => { player.leaveJam(); left?.(); }} style={quietButton}><Text style={quiet}>leave jam</Text></Pressable>
    </View>
  </View>;
}

const rowStyle = { minHeight: 56, flexDirection: 'row', alignItems: 'center', gap: 12, paddingVertical: 8, paddingHorizontal: 8, marginHorizontal: -8, borderRadius: 12 } as const;
const quietButton = { minHeight: 44, justifyContent: 'center' } as const;
