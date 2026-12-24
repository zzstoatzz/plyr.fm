import { Link, type Href } from 'expo-router';
import { Pressable, StyleSheet, View } from 'react-native';
import { packFace } from '@plyr/next-core/icon-packs';
import type { Picture } from '@plyr/next-core/icon-pack-wearing';
import type { SwappableIcon } from '@plyr/next-core/icons';
import { useAppearance } from '../appearance';
import { Action } from '../controls';
import { CaretRight } from '../icons';
import { Text } from '../Text';
import { Drawing } from './Drawing';
import { OUR_ICONS } from './our-icons';
import { OurIcons } from './worn';

/** A pack's icons at a glance. Tapping them puts the pack on, its name opens it, and the one you're wearing offers to change it. */
export function PackCard({ name, note, icons, on, href, onWear }: { name: string; note: string; icons: Partial<Record<SwappableIcon, Picture>>; on: boolean; href?: Href; onWear: () => void }) {
  const theme = useAppearance();
  const words = <Pressable accessibilityRole={href ? 'link' : 'button'} accessibilityLabel={href ? `open ${name}` : `wear ${name}`} accessibilityHint={note} onPress={href ? undefined : onWear} style={styles.words}>
    <View style={{ flexShrink: 1, gap: 2 }}>
      <Text numberOfLines={1} style={{ color: theme.text, fontSize: 17 * theme.scale, fontWeight: '600' }}>{name}</Text>
      <Text numberOfLines={1} style={{ color: theme.muted, fontSize: 14 * theme.scale }}>{note}</Text>
    </View>
    {href ? <CaretRight size={16} color={theme.muted} /> : null}
  </Pressable>;
  return <View style={[styles.card, { backgroundColor: theme.surface, borderColor: on ? theme.accent : theme.line }]}>
    <Pressable testID="icon-pack" accessibilityRole="button" accessibilityLabel={`wear ${name}`} accessibilityState={{ selected: on }} onPress={onWear}
      style={({ pressed }) => [styles.face, { backgroundColor: theme.background, opacity: pressed ? 0.7 : 1 }]}>
      <OurIcons value>{packFace(icons).map(slot => {
        const picture = icons[slot], Ours = OUR_ICONS[slot];
        return <View key={slot} style={styles.cell}>{picture ? <Drawing picture={picture} slot={slot} size={36} /> : <Ours size={30} color={theme.faint} fill={slot === 'liked' ? theme.faint : 'none'} />}</View>;
      })}</OurIcons>
    </Pressable>
    <View style={styles.foot}>
      {href ? <Link href={href} asChild>{words}</Link> : words}
      {on ? <Action label="change icons" href="/icon-packs/edit" /> : null}
    </View>
  </View>;
}

const styles = StyleSheet.create({
  card: { borderRadius: 16, borderWidth: 1.5, overflow: 'hidden' },
  face: { flexDirection: 'row', flexWrap: 'wrap', paddingVertical: 14, paddingHorizontal: 8 },
  cell: { width: '20%', height: 58, alignItems: 'center', justifyContent: 'center' },
  foot: { minHeight: 64, flexDirection: 'row', alignItems: 'center', gap: 12, paddingLeft: 16, paddingRight: 10 },
  words: { flex: 1, minWidth: 0, minHeight: 64, flexDirection: 'row', alignItems: 'center', gap: 8 },
});
