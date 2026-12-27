import { requireNativeView } from 'expo';
import type { ComponentType, ReactNode, Ref } from 'react';
import { Platform, View, type ViewProps } from 'react-native';

export type TabEdgeRef = { scrollToTop(): Promise<void> };

/** Holds our own tab bar: the page's list blurs under what's inside it, and `onScrolledAway` follows the list's direction. iOS 26 and later. */
export const TabEdge = (Platform.OS === 'ios' ? requireNativeView('TabEdge') : View) as ComponentType<ViewProps & {
  ref?: Ref<TabEdgeRef>;
  children?: ReactNode;
  /** the open page; a new one means a new list to follow */
  page: string;
  /** how much of the page the bar covers, above the home indicator */
  covers: number;
  /** how far the tabs themselves reach up from the bottom of the screen */
  tabs: number;
  onScrolledAway?: (event: { nativeEvent: { away: boolean } }) => void;
}>;
