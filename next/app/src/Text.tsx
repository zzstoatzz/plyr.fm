import { StyleSheet, Text as NativeText, TextInput, type TextProps, type TextStyle } from 'react-native';
import { useAppearance } from './appearance';

function useTextStyle(style: TextProps['style'], base?: TextStyle) {
  const theme = useAppearance();
  const resolved = StyleSheet.flatten([base, style]);
  const family = resolved?.fontFamily ?? theme.fontFamily;
  const comic = family === 'PlyrComic';
  const bold = resolved?.fontWeight === 'bold' || Number(resolved?.fontWeight ?? 400) >= 600;
  return [{ color: theme.text, fontFamily: theme.fontFamily }, base, style, comic && { fontFamily: bold ? 'PlyrComicBold' : 'PlyrComic', fontWeight: '400' as const }];
}

export function Text({ style, ...props }: TextProps) {
  return <NativeText {...props} style={useTextStyle(style)} />;
}

/**
 * Words someone wrote (descriptions, bios, comments). Full text is a read-only text view:
 * double-tap or long-press a word, then drag the handles to copy any part. Truncated text,
 * or text inside a button (`whole`), copies whole on long-press so taps still reach the button.
 */
export function Prose({ style, children, numberOfLines, whole, ...props }: TextProps & { whole?: boolean }) {
  const theme = useAppearance();
  const styled = useTextStyle(style, { color: theme.muted, fontSize: 15 * theme.scale, lineHeight: 22 * theme.scale });
  if (typeof children !== 'string' || numberOfLines || whole) return <NativeText selectable numberOfLines={numberOfLines} {...props} style={styled}>{children}</NativeText>;
  return <TextInput value={children} editable={false} multiline scrollEnabled={false} accessibilityRole="text" testID={props.testID}
    style={[styled, { padding: 0, paddingTop: 0, paddingBottom: 0 }]} />;
}

