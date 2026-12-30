import * as Clipboard from 'expo-clipboard';
import { Share, View } from 'react-native';
import { ShareNetwork as ShareIcon } from './icons';
import { LINK_URL } from './config';
import { Button } from './CatalogPieces';
import { PlayerControl } from './PlayerControl';
import { ActionRow } from './ActionRow';
import { shareOpen } from './share-open';
import { toast } from './toast';

export async function copyLink(path: string) {
  try { return await Clipboard.setStringAsync(LINK_URL + path); }
  catch { return false; }
}

export async function shareLink(path: string) {
  try {
    const { action, activityType } = await shareOpen.during(() => Share.share({ message: LINK_URL + path }));
    // iOS closes its sheet without a word, copying included. Android never says what was picked, or whether anything was.
    if (action === Share.sharedAction && activityType) toast.success(activityType.endsWith('CopyToPasteboard') ? 'link copied' : 'link shared');
  } catch (error) {
    if (!(error instanceof Error && error.name === 'AbortError')) toast.error('couldn’t share the link');
  }
}

export function ShareLink({ path, compact = false, menu = false }: { path: string; compact?: boolean; menu?: boolean }) {
  const share = () => shareLink(path);
  return <View style={{ gap: 8 }}>
    {menu ? <ActionRow icon={ShareIcon} label="share" onPress={() => void share()} /> : compact ? <PlayerControl icon={ShareIcon} label="Share" onPress={() => void share()} /> : <Button label="Share" onPress={() => void share()} />}
  </View>;
}

