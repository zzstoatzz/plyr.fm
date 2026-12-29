import { type ReactNode, useState } from 'react';
import { CaretRight as ChevronRight } from './icons';
import type { Icon } from './icons';
import { Link, type Href } from 'expo-router';
import { Pressable, StyleSheet, View } from 'react-native';
import { Text } from './Text';
import { useAppearance } from './appearance';

// danger sets a section apart (red heading and edge, extra space above) so nothing in it sits near everyday rows
export function SettingsSection({ title, icon: Icon, danger, children }: { title: string; icon: Icon; danger?: boolean; children: ReactNode }) {
  const theme = useAppearance();
  const tone = danger ? theme.danger : theme.muted;
  return <View style={{ gap: 10, marginTop: danger ? 28 : 0 }}>
    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8, paddingHorizontal: 4 }}>
      <Icon size={theme.grow(18)} color={tone} />
      <Text accessibilityRole="header" aria-level={2} style={{ color: tone, fontSize: 14 * theme.scale, fontWeight: '600' }}>{title}</Text>
    </View>
    <View style={{ borderRadius: 14, borderWidth: danger ? 1 : StyleSheet.hairlineWidth, borderColor: danger ? theme.danger : theme.hairline, overflow: 'hidden' }}>{children}</View>
  </View>;
}

export function SettingsRow({ label, value, detail, onPress, children, destructive, href, disclosure = true, testID }: {
  label: string; value?: string; detail?: string; onPress?: () => void; children?: ReactNode; destructive?: boolean; href?: Href; disclosure?: boolean; testID?: string;
}) {
  const theme = useAppearance();
  const [pressed, setPressed] = useState(false);
  const content = <>
    <View style={{ flex: 1, minWidth: 0, gap: 4 }}>
      <Text style={{ color: destructive ? theme.danger : theme.text, fontSize: 15 * theme.scale }}>{label}</Text>
      {detail && <Text style={{ color: theme.muted, fontSize: 12 * theme.scale, lineHeight: 18 * theme.scale }}>{detail}</Text>}
      {value && theme.large && <Text style={{ color: theme.muted, fontSize: 14 * theme.scale }}>{value}</Text>}
    </View>
    {value && !theme.large && <Text numberOfLines={2} style={{ maxWidth: '44%', color: theme.muted, fontSize: 14 * theme.scale, textAlign: 'right' }}>{value}</Text>}
    {children}
    {(onPress || href) && disclosure && !destructive && <ChevronRight size={theme.grow(18, 1.3)} color={theme.muted} />}
  </>;
  const style = { minHeight: 60, paddingHorizontal: 16, paddingVertical: 12, flexDirection: 'row' as const, alignItems: 'center' as const, gap: 12,
    borderBottomWidth: StyleSheet.hairlineWidth, borderColor: theme.hairline };
  const control = <Pressable testID={testID} accessibilityRole={href ? 'link' : 'button'} accessibilityLabel={value ? `${label}: ${value}` : label} onPress={onPress} onPressIn={() => setPressed(true)} onPressOut={() => setPressed(false)}
    style={{ ...style, backgroundColor: pressed ? theme.surface : theme.background }}>{content}</Pressable>;
  return href ? <Link href={href} asChild>{control}</Link> : onPress ? control : <View style={[style, { backgroundColor: theme.background }]}>{content}</View>;
}
