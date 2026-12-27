import { useState } from 'react';
import { ChatCircle, Check, LinkSimple, Palette, Headphones, UserCircle as UserRound, Warning } from '../../../src/icons';
import { AT_CLIENTS, atClient } from '@plyr/next-core/at-clients';
import { SOURCE_LINKS } from '@plyr/next-core/source-links';
import { Pressable, Switch, View } from 'react-native';
import { useAuth, signOutHere } from '../../../src/auth';
import { AccountSheet } from '../../../src/account/AccountSheet';
import { forgetFace } from '../../../src/account/faces';
import { toast } from '../../../src/toast';
import { useAppearance } from '../../../src/appearance';
import { Action, Copy, Field, Page, row } from '../../../src/controls';
import { Choice } from '../../../src/AccountPieces';
import { SettingsSection, SettingsRow } from '../../../src/SettingsPieces';
import { Sheet } from '../../../src/Sheet';
import { usePlayback } from '../../../src/playback';
import { useAppPreferences } from '../../../src/preference-context';
import { DiscoverySettings } from '../../../src/discovery/DiscoverySettings';
import { TealSettings } from '../../../src/TealSettings';
import { refreshComments } from '../../../src/track-comments';
import { useWornPack } from '../../../src/icon-packs/worn';
import { SPEED_LOG } from '@plyr/next-core/speed-log';
import { setSpeedLog, useSpeedLogOn } from '../../../src/speed-log/switch';
import { sharePlaybackLog } from '../../../src/share-playback-log';

const themes = ['system', 'light', 'dark'] as const;
const fonts = ['comic-sans', 'system', 'mono', 'serif'] as const;
const accents = [['blue', '#6a9fff'], ['green', '#4ade80'], ['pink', '#f472b6'], ['yellow', '#fbbf24'], ['purple', '#a78bfa'], ['rose', '#fb7185'], ['teal', '#2dd4bf'], ['orange', '#f97316']] as const;
const names = { theme: 'theme', font: 'font', scale: 'interface size', accent: 'accent color', client: 'open profiles in' };
type Picker = keyof typeof names;

export default function Settings() {
  const auth = useAuth();
  const player = usePlayback();
  const { preferences, setPreferences, status, sync } = useAppPreferences();
  const theme = useAppearance();
  const worn = useWornPack();
  const [picker, setPicker] = useState<Picker>();
  const [accent, setAccent] = useState<string>();
  const [error, setError] = useState<string>();
  const [savingHelp, setSavingHelp] = useState(false);
  const [accounts, setAccounts] = useState(false);
  const speedLog = useSpeedLogOn();
  const login = { pathname: '/login', params: { return_to: '/settings' } } as const;
  const fontName = preferences.font === 'comic-sans' ? 'comic sans' : preferences.font;
  return <Page title="settings">
    <SettingsSection title="account" icon={UserRound}>
      {auth.did ? <>
        <SettingsRow label={auth.handle ? `@${auth.handle}` : auth.did} detail={status === 'synced' ? 'your settings are saved with your account.' : status === 'syncing' ? 'saving your settings…' : status === 'error' ? 'couldn’t save settings with your account. your changes are kept on this device.' : 'your settings are saved on this device.'} />
        {status === 'error' && <SettingsRow label="try saving again" disclosure={false} onPress={() => void sync()} />}
        {!auth.accountSync && <SettingsRow label="save preferences across devices" onPress={() => setSavingHelp(true)} />}
        <SettingsRow label="switch or add account" onPress={() => setAccounts(true)} />
        <SettingsRow label="sign out" destructive onPress={() => {
          const leaving = auth.did;
          const was = auth.handle ? '@' + auth.handle : 'that account';
          void signOutHere().then(still => { if (still) toast.success(`signed out of ${was}`); })
            .catch(() => setError('could not revoke this session.'))
            .finally(() => { if (leaving) forgetFace(leaving); });
        }} />
      </> : <SettingsRow label="sign in" detail="settings are saved on this device. sign in to save them with your account." href={login} />}
    </SettingsSection>
    <SettingsSection title="appearance" icon={Palette}>
      <SettingsRow label="theme" value={preferences.theme} onPress={() => setPicker('theme')} />
      <SettingsRow label="font" value={fontName} onPress={() => setPicker('font')} />
      <SettingsRow label="interface size" value={`${Math.round(preferences.scale * 100)}%`} onPress={() => setPicker('scale')} />
      <SettingsRow label="accent color" value={accents.find(([, hex]) => hex === preferences.accent)?.[0] ?? preferences.accent} onPress={() => { setAccent(undefined); setPicker('accent'); }}>
        <View style={{ width: 22, height: 22, borderRadius: 11, backgroundColor: preferences.accent }} />
      </SettingsRow>
      <SettingsRow label="icons" value={preferences.iconPack ? worn?.name ?? 'an icon pack' : 'plyr.fm'} href="/icon-packs" />
    </SettingsSection>
    <SettingsSection title="playback" icon={Headphones}>
      {([
        ['play through collections', 'when you play a track in an album or playlist, keep playing the rest of it', 'playThrough'],
        ['keep playing', 'when your queue runs out, keep playing from the catalog', 'keepPlaying']
      ] as const).map(([label, detail, key]) => <SettingsRow key={key} label={label} detail={detail}>
        <Switch accessibilityLabel={label} value={key === 'keepPlaying' ? player.keepPlaying : preferences[key]} thumbColor={theme.background} trackColor={{ false: theme.border, true: theme.accent }} ios_backgroundColor={theme.border} onValueChange={value => { if (key === 'keepPlaying') player.setKeepPlaying(value); setPreferences({ [key]: value }); }} />
      </SettingsRow>)}
      <SettingsRow label="share playback log" detail="recent play attempts on this device, to send when tracks won’t play" disclosure={false} onPress={() => void sharePlaybackLog(!!auth.did, auth.ready)} />
      <SettingsRow label={SPEED_LOG.label} detail={SPEED_LOG.detail}>
        <Switch testID="speed-log" accessibilityLabel={SPEED_LOG.label} value={speedLog} thumbColor={theme.background} trackColor={{ false: theme.border, true: theme.accent }} ios_backgroundColor={theme.border} onValueChange={setSpeedLog} />
      </SettingsRow>
    </SettingsSection>
    <SettingsSection title="links" icon={LinkSimple}>
      <SettingsRow label="open profiles in" detail="the app you go to from an @handle on plyr.fm" value={atClient(preferences.atprotoClient).label} onPress={() => setPicker('client')} />
      {SOURCE_LINKS.map(link => <SettingsRow key={link.href} label={link.title} value={link.host} href={link.href} />)}
    </SettingsSection>
    {auth.did && <SettingsSection title="your tracks" icon={ChatCircle}>
      <SettingsRow label="timed comments" detail={auth.accountSync ? 'let listeners leave comments on your tracks' : 'sign in again to change this for your tracks'}>
        <Switch accessibilityLabel="timed comments" disabled={!auth.accountSync} value={preferences.allowComments} thumbColor={theme.background} trackColor={{ false: theme.border, true: theme.accent }} ios_backgroundColor={theme.border} onValueChange={value => { setPreferences({ allowComments: value }); refreshComments(); }} />
      </SettingsRow>
    </SettingsSection>}
    <TealSettings key={'teal:' + (auth.did ?? 'anonymous')} />
    <DiscoverySettings key={'discovery:' + (auth.did ?? 'anonymous')} />
    {auth.did && <SettingsSection title="danger zone" icon={Warning} danger>
      <SettingsRow testID="delete-account" label="delete account" detail="remove everything you’ve made on plyr.fm. you’ll confirm on the next screen." destructive href="/delete-account" />
    </SettingsSection>}
    {error && <Copy live>{error}</Copy>}
    {accounts && <AccountSheet close={() => setAccounts(false)} />}
    {savingHelp && <Sheet title="save preferences across devices" close={() => setSavingHelp(false)}>
      <Copy>your appearance and playback settings are saved on this device for this sign-in. sign in again to save them with your account and use them on other devices.</Copy>
      <Action label="continue to sign in" href={login} onPress={() => setSavingHelp(false)} />
    </Sheet>}
    {picker && <Sheet title={names[picker]} close={() => setPicker(undefined)}>
      {picker === 'theme' && themes.map(value => <Choice key={value} label={value} selected={preferences.theme === value} onPress={() => { setPreferences({ theme: value }); setPicker(undefined); }} />)}
      {picker === 'font' && fonts.map(value => <Choice key={value} label={value === 'comic-sans' ? 'comic sans' : value} selected={preferences.font === value} onPress={() => { setPreferences({ font: value }); setPicker(undefined); }} />)}
      {picker === 'client' && AT_CLIENTS.map(client => <Choice key={client.value} label={client.label} selected={preferences.atprotoClient === client.value} onPress={() => { setPreferences({ atprotoClient: client.value }); setPicker(undefined); }} />)}
      {picker === 'scale' && [0.9, 1, 1.15, 1.3].map(value => <Choice key={value} label={`${Math.round(value * 100)}%`} selected={preferences.scale === value} onPress={() => { setPreferences({ scale: value }); setPicker(undefined); }} />)}
      {picker === 'accent' && <>
        <View style={row}>{accents.map(([name, value]) => <Pressable key={value} accessibilityRole="button" accessibilityLabel={`Accent ${name}`} aria-pressed={preferences.accent === value}
          accessibilityState={{ selected: preferences.accent === value }} onPress={() => { setPreferences({ accent: value }); setPicker(undefined); }}
          style={{ width: 52, height: 52, borderRadius: 26, alignItems: 'center', justifyContent: 'center', borderWidth: 1, borderColor: preferences.accent === value ? theme.text : 'transparent' }}>
          <View style={{ width: 34, height: 34, borderRadius: 17, backgroundColor: value, alignItems: 'center', justifyContent: 'center' }}>{preferences.accent === value && <Check color="#10131a" size={18} />}</View>
        </Pressable>)}</View>
        <Field label="custom accent" value={accent ?? preferences.accent} onChangeText={setAccent} maxLength={7} autoCapitalize="none" autoCorrect={false} />
        <Action label="apply accent" disabled={!accent || !/^#[0-9a-f]{6}$/i.test(accent)} onPress={() => { if (accent) { setPreferences({ accent }); setPicker(undefined); } }} />
      </>}
    </Sheet>}
  </Page>;
}
