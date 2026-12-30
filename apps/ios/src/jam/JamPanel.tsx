import { useState } from 'react';
import { Pressable, TextInput, View } from 'react-native';
import { randomUUID } from 'expo-crypto';
import * as Haptics from 'expo-haptics';
import type { Href } from 'expo-router';
import { linkIsFor, whoCanJoin, type JamGuest } from '@plyr/next-core/jam-hosting';
import { NEW_JAMS_RECORD } from '@plyr/next-core/jam-records';
import { sayFailure } from '@plyr/next-core/plain-error';
import { resolveHandle } from '@plyr/next-core/auth-state';
import { AccountPicker } from '../AccountPicker';
import { useAppearance } from '../appearance';
import { login, signInCancelled, useAuth } from '../auth';
import type { Did } from '../auth-state';
import { useFaces } from '../account/faces';
import { Cover } from '../CatalogPieces';
import { CopyLink } from '../CopyLink';
import { Action, Copy } from '../controls';
import { LINK_URL } from '../config';
import { Pill } from '../HeroPieces';
import { Check, LinkSimple, ShareNetwork } from '../icons';
import { usePlayback, usePlaybackClock } from '../playback';
import { copyLink, shareLink } from '../ShareLink';
import { Text } from '../Text';
import { toast } from '../toast';
import { inviteToJam, openJam, startJam, useHostedJam } from './session';

const isDid = (value: unknown): value is Did => typeof value === 'string' && /^did:(plc|web):[^/?#~\s]+$/.test(value);
const buzz = (played: Promise<void>) => { void played.catch(() => {}); };

/** Starting, sharing and leaving a jam: the sheet's content, and the jam page's once you're in. */
export function JamPanel({ starting, setStarting, returnTo, navigate, left }: {
  /** the key of the jam being started */
  starting: string; setStarting(key: string): void;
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
  /** whether the link went into the clipboard, once it was tried */
  const [copied, setCopied] = useState<boolean>();
  const { jam } = player;
  const hosting = !!jam && jam.host === auth.did;
  const mine = useHostedJam(hosting ? jam : undefined);
  const faces = useFaces(jam && !hosting ? [jam.host] : []);

  async function run(action: () => Promise<unknown>, failed: string) {
    if (busy) return;
    setBusy(true);
    try { await action(); }
    catch (error) {
      setCopied(undefined);
      if (signInCancelled(error)) return;
      buzz(Haptics.notificationAsync(Haptics.NotificationFeedbackType.Warning));
      toast.error(sayFailure(error, failed));
    } finally { setBusy(false); setPicked(undefined); setStarting(''); }
  }

  /** Starts the jam, or lets more people into it. The link is copied in the same tap. */
  function letIn(who: { open?: boolean; guest?: JamGuest }, failed: string, undo?: () => void) {
    if (busy) return;
    buzz(Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light));
    const key = jam?.key ?? randomUUID();
    if (!jam) setStarting(key);
    void run(async () => {
      setCopied(await copyLink(pathTo(auth.did!, key)));
      try {
        if (!jam) await startJam(player, clock, key, who);
        else if (who.guest) await inviteToJam(key, who.guest);
        else await openJam(key, true);
      } catch (error) { undo?.(); throw error; }
      buzz(Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success));
    }, failed);
  }

  function invite(guest: JamGuest) {
    if (busy) return;
    setPicked(guest);
    setHandle('');
    letIn({ guest }, `couldn’t invite ${guest.name}. try again.`, () => setHandle(guest.handle));
  }

  const goPublic = () => letIn({ open: true }, jam ? 'couldn’t change who can join. try again.' : 'couldn’t start the jam, so its link won’t work. try again.');
  function goPrivate() {
    if (!jam || busy) return;
    setCopied(undefined);
    void run(() => openJam(jam.key, false), 'couldn’t change who can join. try again.');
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

  const who = <AccountPicker plain label="invite someone" value={handle} change={setHandle} disabled={busy} submit={() => void typed()}
    onPick={actor => { if (isDid(actor.did)) invite({ did: actor.did, name: actor.displayName || '@' + actor.handle, handle: actor.handle, avatar: actor.avatar }); }} />;
  const strong = { color: theme.text, fontSize: 16 * theme.scale, fontWeight: '600' } as const;
  const line = { color: theme.muted, fontSize: 15 * theme.scale };

  if (!jam && !starting) return <View style={{ gap: 8 }}>
    {who}
    {!handle.trim() && <Pressable accessibilityRole="button" accessibilityState={{ disabled: busy }} disabled={busy} onPress={goPublic}
      style={({ pressed }) => [rowStyle, { backgroundColor: pressed ? theme.hover : 'transparent' }]}>
      <View style={[circle, { backgroundColor: theme.hover }]}><LinkSimple size={19} color={theme.text} /></View>
      <View style={{ flex: 1 }}>
        <Text style={strong}>start a public jam</Text>
        <Text style={line}>copies its link, for anyone you send it to</Text>
      </View>
    </Pressable>}
  </View>;

  const guest = !!jam && !hosting;
  const path = pathTo(jam?.host ?? auth.did, jam?.key ?? starting);
  const shown = guest ? [{ did: jam.host, avatar: faces[jam.host]?.avatar }] : copied ? [] : picked ? [picked] : mine && !mine.open ? mine.guests.slice(0, 4) : [];
  return <View style={{ gap: 12 }}>
    <View style={{ minHeight: 44, flexDirection: 'row', alignItems: 'center', gap: 12 }}>
      {copied && !guest && <View style={[circle, { backgroundColor: theme.accent }]}><Check size={20} color={theme.onAccent} /></View>}
      {shown.length > 0 && <View style={{ flexDirection: 'row' }} aria-hidden>{shown.map((person, index) =>
        <View key={person.did} style={{ marginLeft: index ? -12 : 0, borderRadius: 22, borderWidth: 2, borderColor: theme.surface }}><Cover round uri={person.avatar} size={40} /></View>)}</View>}
      <View accessibilityLiveRegion="polite" style={{ flex: 1 }}>
        {copied && !guest && <Text style={[strong, { fontWeight: '700' }]}>link copied</Text>}
        <Text style={line}>{guest ? jam.state ? `${faces[jam.host]?.name ?? 'the host'} is hosting` : 'joining the jam…'
          : copied ? linkIsFor(jam?.state && !picked ? mine : undefined) : picked ? `inviting ${picked.name}…` : !jam?.state ? 'starting the jam…' : mine ? whoCanJoin(mine) : ''}</Text>
      </View>
    </View>
    {!!jam?.error && <Copy live>{jam.error}</Copy>}
    {!guest && <>
      <View style={{ flexDirection: theme.large ? 'column' : 'row', gap: 8 }}>
        <CopyLink path={path} again={copied} onCopied={() => setCopied(true)} />
        <View style={{ flex: 1, flexDirection: 'row', opacity: jam?.state ? 1 : 0.5 }}>
          <Pill primary icon={<ShareNetwork size={18} color={theme.onAccent} />} label="send the link" accessibilityLabel="send the link" onPress={() => { if (jam?.state) void shareLink(path); }} />
        </View>
      </View>
      {copied === false && <View style={{ gap: 6 }}>
        <Text style={line}>couldn’t copy it here. it’s this one:</Text>
        <TextInput accessibilityLabel="the jam’s link" value={LINK_URL + path} editable={false} selectTextOnFocus style={{ color: theme.text, fontSize: 16, padding: 12, borderRadius: 10, backgroundColor: theme.hover }} />
      </View>}
      {who}
    </>}
    <View style={{ flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'space-between' }}>
      {hosting && <Pressable accessibilityRole="button" disabled={busy} onPress={mine?.open ? goPrivate : goPublic} style={quietButton}><Text style={line}>{mine?.open ? 'make it invite only' : 'let anyone with the link join'}</Text></Pressable>}
      {jam && <Pressable accessibilityRole="button" onPress={() => { player.leaveJam(); left?.(); }} style={quietButton}><Text style={line}>leave jam</Text></Pressable>}
    </View>
  </View>;
}

const pathTo = (host: string, key: string) => `/jam/${encodeURIComponent(`${host}~${key}`)}`;
const circle = { width: 40, height: 40, borderRadius: 20, alignItems: 'center', justifyContent: 'center' } as const;
const rowStyle = { minHeight: 56, flexDirection: 'row', alignItems: 'center', gap: 12, paddingVertical: 8, paddingHorizontal: 8, marginHorizontal: -8, borderRadius: 12 } as const;
const quietButton = { minHeight: 44, justifyContent: 'center' } as const;
