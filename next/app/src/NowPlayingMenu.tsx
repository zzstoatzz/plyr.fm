import { useRef, useState } from 'react';
import { Pressable, StyleSheet, View, type ViewInstance } from 'react-native';
import type { Track } from '@plyr/next-core/api';
import { isBroadcast } from '@plyr/next-core/radio';
import { useAppearance } from './appearance';
import { DotsThree } from './icons';
import { Sheet, type Anchor } from './Sheet';
import { SleepTimerChoices, useSleepTimerOffered } from './sleep-timer';
import { TrackMenu } from './TrackMenu';

/** Now playing's ⋯: the track's menu, led by the sleep timer. A live broadcast has only the timer. */
export function NowPlayingMenu({ track }: { track: Track }) {
  const theme = useAppearance();
  const offered = useSleepTimerOffered();
  const [open, setOpen] = useState<Anchor>();
  const button = useRef<ViewInstance>(null);
  const broadcast = isBroadcast(track);
  if (broadcast && !offered) return null;
  const close = () => setOpen(undefined);
  return <View ref={button}>
    <Pressable testID="now-playing-menu" accessibilityRole="button" accessibilityLabel={`More for ${track.metadata.title}`}
      onPress={() => button.current?.measureInWindow((x, y, width, height) => setOpen({ x, y, width, height }))} style={styles.button}>
      {({ pressed, hovered }: { pressed: boolean; hovered?: boolean }) =>
        <View style={[styles.disc, { backgroundColor: pressed || hovered ? theme.hover : 'transparent' }]}><DotsThree size={24} color={theme.text} weight="bold" /></View>}
    </Pressable>
    {open && (broadcast ? <Sheet title="sleep timer" anchor={open} close={close}><SleepTimerChoices track={track} done={close} /></Sheet>
      : <TrackMenu track={track} anchor={open} close={close} sleepTimer={offered} />)}
  </View>;
}

const styles = StyleSheet.create({
  button: { width: 44, height: 44, alignItems: 'center', justifyContent: 'center' },
  disc: { width: 44, height: 44, borderRadius: 22, alignItems: 'center', justifyContent: 'center' },
});
