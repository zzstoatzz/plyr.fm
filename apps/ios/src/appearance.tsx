import { createContext, useContext, useEffect, useLayoutEffect, useMemo, useState, type ReactNode } from 'react';
import { AccessibilityInfo, Appearance as SystemAppearance, Platform, useColorScheme, useWindowDimensions } from 'react-native';
import { textSize } from './text-size';
import type { PersonalPreferences } from './preference-sync';
import { onAccent, palettes, readableAccent } from '@plyr/next-core/colors';

const { light, dark } = palettes;
const Appearance = createContext({ ...light, accent: '#244fa9', onAccent: '#ffffff', fontFamily: undefined as string | undefined, scale: 1, dark: false, reduceMotion: true, ...textSize(1, 1) });

export function AppearanceProvider({ preferences, children }: { preferences: PersonalPreferences; children: ReactNode }) {
  const system = useColorScheme();
  const { fontScale } = useWindowDimensions();
  const [reduceMotion, setReduceMotion] = useState(true);
  useEffect(() => {
    let live = true;
    void AccessibilityInfo.isReduceMotionEnabled().then(value => { if (live) setReduceMotion(value); }, () => undefined);
    const listener = AccessibilityInfo.addEventListener('reduceMotionChanged', setReduceMotion);
    return () => { live = false; listener.remove(); };
  }, []);
  // the clock and battery, the keyboard and the share sheet follow the phone's theme unless told: a dark plyr.fm on a light phone had a black clock on black
  useLayoutEffect(() => { if (Platform.OS === 'ios') SystemAppearance.setColorScheme(preferences.theme === 'system' ? 'unspecified' : preferences.theme); }, [preferences.theme]);
  const isDark = (preferences.theme === 'system' ? system : preferences.theme) === 'dark';
  const palette = isDark ? dark : light;
  const accent = useMemo(() => readableAccent(preferences.accent, [palette.background, palette.surface]), [preferences.accent, palette]);
  const fontFamily = preferences.font === 'comic-sans' ? 'PlyrComic' : preferences.font === 'mono' ? Platform.select({ ios: 'Menlo', default: 'monospace' })
    : preferences.font === 'serif' ? Platform.select({ ios: 'Georgia', default: 'serif' }) : undefined;
  return <Appearance.Provider value={{
    ...palette, accent, onAccent: onAccent(accent), fontFamily, scale: preferences.scale, dark: isDark, reduceMotion, ...textSize(fontScale, preferences.scale)
  }}>{children}</Appearance.Provider>;
}

/** The look of the other theme, for what has to stand out from the page. */
export function useOppositeAppearance() {
  const theme = useContext(Appearance);
  const palette = theme.dark ? light : dark;
  const accent = readableAccent(theme.accent, [palette.background, palette.surface]);
  return { ...theme, ...palette, accent, onAccent: onAccent(accent), dark: !theme.dark };
}

export const useAppearance = () => useContext(Appearance);
