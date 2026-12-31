/** iOS's accessibility text sizes start past this. */
export const LARGE_TEXT = 1.5;

/** The page's text size: the phone's setting times the app's own. `grow` keeps an icon or a cover in step with words, only at the large sizes. */
export function textSize(fontScale: number, scale: number) {
  const textScale = fontScale * scale;
  const large = textScale > LARGE_TEXT;
  return { large, grow: (size: number, most = 1.6) => large ? Math.round(size * Math.min(textScale, most)) : size };
}

/** Apple grows headings less than body text, so the words people read stay the ones that gain most. */
export function rampFor(fontSize: number): 'title1' | 'title3' | 'body' {
  return fontSize >= 26 ? 'title1' : fontSize >= 20 ? 'title3' : 'body';
}

/** Room for words at the large sizes: two more lines before they are cut, and lines set closer together. */
export function roomFor({ fontSize, lineHeight, lines }: { fontSize?: number; lineHeight?: number; lines?: number }) {
  return {
    lines: lines ? lines + 2 : lines,
    lineHeight: fontSize && lineHeight ? Math.min(lineHeight, fontSize * 1.2) : lineHeight,
  };
}
