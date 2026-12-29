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

export type TabPickItem = {
  /** the route the tab opens */
  name: string;
  label: string;
  /** Apple's symbol, and the one to show while the tab is open */
  symbol: string; openSymbol: string;
  /** a picture to show instead of the symbol; `tinted` ones take the tab's color */
  picture?: string; tinted?: boolean; round?: boolean;
  /** holding the tab calls `onHoldTab` */
  holds?: boolean;
};

/** The tabs themselves, with the system's own glass selection to tap or drag. It opens the pages itself; `onPick` is a tap on the tab that's already open, or any tap if it can't. */
export const TabPick = (Platform.OS === 'ios' ? requireNativeView('TabEdge', 'TabPick') : View) as ComponentType<ViewProps & {
  items: TabPickItem[];
  open: number;
  accent: ColorValue; ink: ColorValue; dark: boolean;
  onPick: (event: { nativeEvent: { index: number } }) => void;
  onHoldTab: () => void;
}>;
