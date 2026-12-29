import { sayFailure } from '@plyr/next-core/plain-error';
import { useState } from 'react';
import { Switch, View } from 'react-native';
import { tealCopy } from '@plyr/next-core/teal-scrobble';
import { useAppearance } from './appearance';
import { authorizeScrobbling, canScrobble, signInCancelled, useAuth } from './auth';
import { Action, Copy } from './controls';
import { Plugs } from './icons';
import { useAppPreferences } from './preference-context';
import { SettingsRow, SettingsSection } from './SettingsPieces';
import { Text } from './Text';

export function TealSettings() {
  const { did } = useAuth();
  const theme = useAppearance();
  const { preferences, setPreferences } = useAppPreferences();
  const [connecting, setConnecting] = useState(false);
  const [error, setError] = useState('');
  const on = preferences.tealScrobbling;

  async function toggle(enabled: boolean) {
    setError('');
    if (!enabled) {
      setPreferences({ tealScrobbling: false });
      return;
    }
    setConnecting(true);
    try {
      await authorizeScrobbling();
      setPreferences({ tealScrobbling: true });
    } catch (failure) {
      if (!signInCancelled(failure)) setError(sayFailure(failure, tealCopy.failed));
    } finally {
      setConnecting(false);
    }
  }

  return <>
    <SettingsSection title="integrations" icon={Plugs}>
      {!did ? <SettingsRow label={tealCopy.label} detail="sign in to connect teal.fm" href={{ pathname: '/login', params: { return_to: '/settings' } }} />
        : on && !canScrobble() ? <NotLogging busy={connecting} allow={() => void toggle(true)} turnOff={() => void toggle(false)} />
        : <SettingsRow label={tealCopy.label} detail={connecting ? 'connecting to teal.fm…' : on ? tealCopy.on : tealCopy.off}>
          <Switch accessibilityLabel={tealCopy.label} disabled={connecting} value={on}
            thumbColor={theme.background} trackColor={{ false: theme.border, true: theme.accent }}
            ios_backgroundColor={theme.border} onValueChange={value => void toggle(value)} />
        </SettingsRow>}
    </SettingsSection>
    {!!error && <Copy live>{error}</Copy>}
  </>;
}

function NotLogging({ busy, allow, turnOff }: { busy: boolean; allow: () => void; turnOff: () => void }) {
  const theme = useAppearance();
  return <View style={{ gap: 10, paddingHorizontal: 16, paddingVertical: 14, backgroundColor: theme.background }}>
    <View style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', columnGap: 12, rowGap: 4 }}>
      <Text style={{ flexShrink: 1, color: theme.text, fontSize: 15 * theme.scale }}>{tealCopy.label}</Text>
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
        <View style={{ width: 8, height: 8, borderRadius: 4, backgroundColor: theme.danger }} />
        <Text style={{ color: theme.danger, fontSize: 13 * theme.scale, fontWeight: '600' }}>{tealCopy.notLogging}</Text>
      </View>
    </View>
    <Text style={{ color: theme.muted, fontSize: 13 * theme.scale, lineHeight: 19 * theme.scale }}>{tealCopy.missing('this phone')}</Text>
    <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
      <Action primary label={busy ? 'connecting…' : tealCopy.allow} disabled={busy} onPress={allow} />
      <Action label={tealCopy.turnOff} disabled={busy} onPress={turnOff} />
    </View>
  </View>;
}
