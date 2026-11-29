import { Pressable, StyleSheet } from 'react-native';
import { router } from 'expo-router';
import { useAppearance } from './appearance';
import { PencilSimple } from './icons';
import { Text } from './Text';

/** the artist's way into edit track from their track page, where every listener-facing detail, who can listen included, is changed */
export function EditTrackButton({ id }: { id: string }) {
  const theme = useAppearance();
  return <Pressable accessibilityRole="button" accessibilityLabel="Edit track" onPress={() => router.push({ pathname: '/edit-track/[id]', params: { id } })}
    style={({ pressed }) => [styles.button, { backgroundColor: pressed ? theme.hover : theme.raised }]}>
    <PencilSimple size={17 * theme.scale} color={theme.text} />
    <Text style={{ color: theme.text, fontFamily: theme.fontFamily, fontSize: 15 * theme.scale, fontWeight: '700' }}>edit</Text>
  </Pressable>;
}

const styles = StyleSheet.create({
  button: { flexDirection: 'row', alignItems: 'center', gap: 7, minHeight: 44, paddingHorizontal: 16, borderRadius: 22 },
});
