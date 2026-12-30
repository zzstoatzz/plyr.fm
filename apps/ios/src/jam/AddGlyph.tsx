import { View } from 'react-native';
import { useAppearance } from '../appearance';
import { Check, ListPlus, Plus } from '../icons';

/** In a jam, where a play button would be: a song goes to everyone's queue. */
export function AddGlyph({ added, size = 20 }: { added: boolean; size?: number }) {
  const theme = useAppearance();
  return added ? <Check size={theme.grow(size)} color={theme.accent} strokeWidth={2.5} /> : <Plus size={theme.grow(size)} color={theme.text} />;
}

/** The same in the corner of a cover that is itself the button. `queue`: where a + beside it means something else. */
export function AddCorner({ added, queue }: { added: boolean; queue?: boolean }) {
  const theme = useAppearance();
  const Mark = added ? Check : queue ? ListPlus : Plus;
  return <View pointerEvents="none" aria-hidden style={{ position: 'absolute', right: 3, bottom: 3, width: 20, height: 20, borderRadius: 10, alignItems: 'center', justifyContent: 'center', backgroundColor: added ? theme.accent : 'rgba(0,0,0,0.72)' }}>
    <Mark size={13} color={added ? theme.onAccent : '#fff'} strokeWidth={2.5} />
  </View>;
}
