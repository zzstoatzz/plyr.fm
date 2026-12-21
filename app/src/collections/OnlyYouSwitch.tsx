import { Switch, View } from 'react-native';
import { useAppearance } from '../appearance';
import { Text } from '../Text';

/** the new-playlist choice: everyone, or only you */
export function OnlyYouSwitch({ value, onChange, allowed, disabled }: { value: boolean; onChange: (value: boolean) => void; allowed: boolean; disabled: boolean }) {
  const theme = useAppearance();
  return <View style={{ flexDirection: 'row', alignItems: 'center', gap: 12, paddingVertical: 6 }}>
    <View style={{ flex: 1, minWidth: 0, gap: 4 }}>
      <Text style={{ color: theme.text, fontSize: 15 * theme.scale }}>only you can see it</Text>
      <Text style={{ color: theme.muted, fontSize: 12 * theme.scale, lineHeight: 18 * theme.scale }}>
        {allowed ? 'nobody else sees it, or that it exists.' : 'sign in again to keep playlists only you can see.'}
      </Text>
    </View>
    <Switch accessibilityLabel="only you can see it" disabled={disabled || !allowed} value={value}
      thumbColor={theme.background} trackColor={{ false: theme.border, true: theme.accent }}
      ios_backgroundColor={theme.border} onValueChange={onChange} />
  </View>;
}
