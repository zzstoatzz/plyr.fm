import { requireNativeView } from 'expo';
import type { ComponentType, ReactNode, Ref } from 'react';
import { Platform, View, type ColorValue, type ViewProps } from 'react-native';

export type TabEdgeRef = { scrollToTop(): Promise<void> };

/** Holds our own tab bar: lists get room to clear it, and `onScrolledAway` follows the list's direction. */
export const TabEdge = (Platform.OS === 'ios' ? requireNativeView('TabEdge') : View) as ComponentType<ViewProps & {
  ref?: Ref<TabEdgeRef>;
  children?: ReactNode;
  /** the open page; a new one means a new list to follow */
  page: string;
  /** how much of the page the bar covers, above the home indicator */
  covers: number;
  onScrolledAway?: (event: { nativeEvent: { away: boolean } }) => void;
}>;

/** Blurs what's under it and fades it into `ground`, nearly solid behind the bottom `tabs` points. */
export const TabFade = (Platform.OS === 'ios' ? requireNativeView('TabEdge', 'TabFade') : View) as ComponentType<ViewProps & { ground: ColorValue; dark: boolean; tabs: number }>;
