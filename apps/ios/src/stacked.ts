import { StyleSheet } from 'react-native';

/**
 * How a row or a card rearranges at the large text sizes: the cover on top, the words below it across the full width,
 * and the row's button in the corner beside the cover. Apple's guidance, and what its own lists do.
 */
export const stacked = StyleSheet.create({
  row: { flexDirection: 'column', alignItems: 'flex-start' },
  words: { flexGrow: 0, flexShrink: 0, flexBasis: 'auto', alignSelf: 'stretch' },
  /** A line of a wrapping row to itself. Shrink stays off: with it on, iOS squeezes this in beside its neighbors instead of wrapping. */
  line: { flexGrow: 1, flexShrink: 0, flexBasis: '100%' },
  /** For a row that fills a fixed height at normal sizes: as tall as its words instead. */
  tall: { flexGrow: 0, flexShrink: 0, flexBasis: 'auto' },
  corner: { position: 'absolute', top: 8, right: 6 },
});
