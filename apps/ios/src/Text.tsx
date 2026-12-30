import { Linking, Share, StyleSheet, Text as NativeText, TextInput, type TextProps, type TextStyle } from 'react-native';
import { hasLinks, linkParts } from '@plyr/next-core/linked-text';
import { useAppearance } from './appearance';
import { rampFor, roomFor } from './text-size';
import { toast } from './toast';
import { shareOpen } from './share-open';

/** Text's own style rule, for the few places that draw words without it: the comic font has a separate bold file. */
export function useTextStyle(style: TextProps['style'], base?: TextStyle) {
  const theme = useAppearance();
  const resolved = StyleSheet.flatten([base, style]);
  const family = resolved?.fontFamily ?? theme.fontFamily;
  const comic = family === 'PlyrComic';
  const bold = resolved?.fontWeight === 'bold' || Number(resolved?.fontWeight ?? 400) >= 600;
  return [{ color: theme.text, fontFamily: theme.fontFamily }, base, style, comic && { fontFamily: bold ? 'PlyrComicBold' : 'PlyrComic', fontWeight: '400' as const }];
}

/** How far the system's text size grows words in a bar of fixed height, about where iOS stops growing its own titles. */
export const HEADER_SCALE = 1.35;

/**
 * At iOS's accessibility sizes words get more lines before they are cut, and headings grow less than body text.
 * Text with `maxFontSizeMultiplier` or `adjustsFontSizeToFit` sits somewhere that can't grow, so it keeps the lines it asked for.
 */
export function Text({ style, ...props }: TextProps) {
  return <NativeText {...props} {...useLargeText(useTextStyle(style), props)} />;
}

function useLargeText(style: TextProps['style'], { numberOfLines, maxFontSizeMultiplier, adjustsFontSizeToFit }: TextProps): Pick<TextProps, 'style' | 'numberOfLines' | 'dynamicTypeRamp'> {
  const { large } = useAppearance();
  if (!large || maxFontSizeMultiplier || adjustsFontSizeToFit) return { style, numberOfLines };
  const { fontSize, lineHeight } = StyleSheet.flatten(style) ?? {};
  const room = roomFor({ fontSize: typeof fontSize === 'number' ? fontSize : undefined, lineHeight: typeof lineHeight === 'number' ? lineHeight : undefined, lines: numberOfLines });
  return { style: room.lineHeight === undefined ? style : [style, { lineHeight: room.lineHeight }], numberOfLines: room.lines,
    // words without a size of their own are inside other words, and take theirs
    ...(typeof fontSize === 'number' ? { dynamicTypeRamp: rampFor(fontSize) } : {}) };
}

/**
 * Words someone wrote (descriptions, bios, comments). Full text is a read-only text view:
 * double-tap or long-press a word, then drag the handles to copy any part. Truncated text,
 * or text inside a button (`whole`), copies whole on long-press so taps still reach the button.
 * With `links` (descriptions, bios), markdown and bare web links open on tap and share on long-press; text with links copies whole.
 */
export function Prose({ style, children, numberOfLines, whole, links, ...props }: TextProps & { whole?: boolean; links?: boolean }) {
  const theme = useAppearance();
  const large = useLargeText(useTextStyle(style, { color: theme.muted, fontSize: 15 * theme.scale, lineHeight: 22 * theme.scale }), { ...props, numberOfLines });
  const parts = links && typeof children === 'string' ? linkParts(children) : undefined;
  if (parts && hasLinks(parts)) return <NativeText selectable {...props} {...large}>
    {parts.map((part, index) => part.href
      ? <NativeText key={index} accessibilityRole="link" style={{ color: theme.accent, textDecorationLine: 'underline' }}
        onPress={() => void Linking.openURL(part.href!).catch(() => toast.error('couldn’t open that link'))}
        onLongPress={() => void shareOpen.during(() => Share.share({ url: part.href! })).catch(() => undefined)}>{part.text}</NativeText>
      : part.text)}
  </NativeText>;
  if (typeof children !== 'string' || numberOfLines || whole) return <NativeText selectable {...props} {...large}>{children}</NativeText>;
  // the input takes dynamicTypeRamp like Text does, its types just leave it out
  return <TextInput value={children} editable={false} multiline scrollEnabled={false} accessibilityRole="text" testID={props.testID}
    {...{ dynamicTypeRamp: large.dynamicTypeRamp }} style={[large.style, { padding: 0, paddingTop: 0, paddingBottom: 0 }]} />;
}

