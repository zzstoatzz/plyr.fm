import { useEffect, useState } from 'react';
import { View } from 'react-native';
import * as Haptics from 'expo-haptics';
import { useAppearance } from './appearance';
import { Pill } from './HeroPieces';
import { Check, LinkSimple } from './icons';
import { copyLink } from './ShareLink';
import { toast } from './toast';

/** Copies a link and says so on the button itself, where you're already looking. `again`: it's copied already, which is said right above. */
export function CopyLink({ path, again = false, onCopied }: { path: string; again?: boolean; onCopied?(): void }) {
  const theme = useAppearance();
  const [pressed, setPressed] = useState(0);
  useEffect(() => {
    if (!pressed) return;
    const timer = setTimeout(() => setPressed(0), 2_500);
    return () => clearTimeout(timer);
  }, [pressed]);
  async function copy() {
    if (!await copyLink(path)) { toast.error('couldn’t copy the link. try again.'); return; }
    void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success).catch(() => {});
    setPressed(count => count + 1);
    onCopied?.();
  }
  const Icon = pressed ? Check : LinkSimple;
  const label = pressed ? 'copied' : again ? 'copy again' : 'copy link';
  return <View accessibilityLiveRegion="polite" style={{ flex: 1, flexDirection: 'row' }}>
    <Pill icon={<Icon size={18} color={theme.text} />} label={label} accessibilityLabel={label} onPress={() => void copy()} />
  </View>;
}
