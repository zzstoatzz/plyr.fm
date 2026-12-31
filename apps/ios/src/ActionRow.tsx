import { Link, router, type Href } from 'expo-router';
import { Check, type Icon } from './icons';
import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from 'react';
import { Pressable, StyleSheet, View, type ViewInstance } from 'react-native';
import { Text } from './Text';
import { useAppearance } from './appearance';
import type { MenuSlide } from './menu-slide';

/** Rows inside a dropdown anchored to its button sit tighter than rows in a sheet. */
export const CompactRows = createContext(false);

/** In a menu opened by a hold: the finger that opened it, and whether the menu sits above that finger. */
export const HeldMenu = createContext<{ slide: MenuSlide; above: boolean } | undefined>(undefined);

/** A held menu's actions, the first one always nearest the finger: a menu above the row is read from the bottom up. `form`: one of them has opened into a page of its own. */
export function HeldRows({ form, children }: { form?: boolean; children: ReactNode }) {
  const above = useContext(HeldMenu)?.above;
  return <View style={{ flexDirection: above && !form ? 'column-reverse' : 'column' }}>{children}</View>;
}

/** The line between two groups of actions. Rows in a sheet have a line each already, so there it's a space. */
export function RowBreak() {
  const theme = useAppearance();
  const compact = useContext(CompactRows);
  return <View style={compact ? { height: 1, marginVertical: 5, marginHorizontal: 12, backgroundColor: theme.line } : { height: 14 }} />;
}

export function ActionRow({ label, icon: Icon, onPress, onSlide, href, disabled, selected, testID }: {
  label: string; icon: Icon; onPress?: () => void; /** let go on after a hold, where that should do more than a tap */ onSlide?: () => void; href?: Href; disabled?: boolean; /** one of a set of choices, and whether it's the one */ selected?: boolean; testID?: string;
}) {
  const theme = useAppearance();
  const [pressed, setPressed] = useState(false);
  const [hovered, setHovered] = useState(false);
  const [under, setUnder] = useState(false);
  const compact = useContext(CompactRows);
  const slide = useContext(HeldMenu)?.slide;
  const node = useRef<ViewInstance>(null);
  const choose = useRef<() => void>(undefined);
  choose.current = () => { (onSlide ?? onPress)?.(); if (href) router.navigate(href); };
  useEffect(() => disabled ? undefined : slide?.add({ frame: () => node.current?.getBoundingClientRect(), mark: setUnder, choose: () => choose.current?.() }), [slide, disabled]);
  const control = <Pressable ref={node} testID={testID} accessibilityRole={href ? 'link' : 'button'} accessibilityLabel={label}
    accessibilityState={{ disabled, selected }} disabled={disabled} onPress={onPress} onPressIn={() => setPressed(true)} onPressOut={() => setPressed(false)} onHoverIn={() => setHovered(true)} onHoverOut={() => setHovered(false)}
    style={{ minHeight: compact ? 40 : 54, flexDirection: 'row', alignItems: 'center', gap: compact ? 12 : 14, paddingHorizontal: compact ? 12 : 8,
      paddingVertical: compact ? 8 : 12, borderBottomWidth: compact ? 0 : StyleSheet.hairlineWidth, borderColor: theme.hairline, borderRadius: compact ? 8 : 0,
      backgroundColor: compact ? pressed || hovered || under ? theme.hover : 'transparent' : pressed ? theme.surface : 'transparent', opacity: disabled ? 0.45 : 1 }}>
    <View style={{ width: theme.grow(compact ? 20 : 24), alignItems: 'center' }}><Icon size={theme.grow(compact ? 18 : 21)} color={theme.muted} /></View>
    <Text style={{ flex: 1, color: theme.text, fontSize: (compact ? 14.5 : 16) * theme.scale }}>{label}</Text>
    {selected ? <Check size={compact ? 16 : 18} color={theme.accent} weight="bold" /> : null}
  </Pressable>;
  return href ? <Link href={href} asChild>{control}</Link> : control;
}
