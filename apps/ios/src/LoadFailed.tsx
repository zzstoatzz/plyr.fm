import { Pressable, StyleSheet, View } from 'react-native';
import { useAppearance } from './appearance';
import { Copy } from './controls';
import { Text } from './Text';

/** The one line for a part of a screen that didn't load, in the place it would have been, with a way to ask again.
 *  Something the listener pressed that failed is a toast instead, or a line inside the form it was sent from. */
export function LoadFailed({ what, message = `could not load ${what}.`, retry }: { what?: string; /** in place of "could not load …" */ message?: string; retry: () => void }) {
  const theme = useAppearance();
  return <View accessibilityRole="alert" style={styles.line}>
    <View style={styles.words}><Copy live>{message}</Copy></View>
    <Pressable accessibilityRole="button" accessibilityLabel={`try again. ${message}`} onPress={retry} style={({ pressed }) => [styles.retry, pressed && { opacity: 0.6 }]}>
      <Text style={{ color: theme.accent, fontFamily: theme.fontFamily, fontSize: 15 * theme.scale, fontWeight: '600' }}>try again</Text>
    </Pressable>
  </View>;
}

const styles = StyleSheet.create({
  line: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', columnGap: 12 },
  words: { flexShrink: 1 },
  retry: { minHeight: 44, justifyContent: 'center' },
});
