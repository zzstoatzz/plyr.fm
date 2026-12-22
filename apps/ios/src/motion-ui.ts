// Motion that runs on the UI thread (Reanimated), on the same core springs as apps/ios/src/motion.ts. Use it for values
// the native driver of Animated can't move (width, height, corner radius), so a busy JS thread can't drop frames.
import { withSpring, type WithSpringConfig } from 'react-native-reanimated';
import { scheduleOnRN } from 'react-native-worklets';
import { springPhysics, type SpringName } from '@plyr/next-core/motion/springs';

/** A Reanimated spring config for a core spring. Reduced motion follows the system setting. */
export function uiSpring(name: SpringName = 'settle'): WithSpringConfig {
  const { stiffness, damping, mass } = springPhysics(name);
  return { stiffness, damping, mass };
}

/** `shared.value = springTo(0, 'snap', done)`: springs a shared value, calling `done` on the JS thread once it rests. */
export function springTo(toValue: number, name: SpringName = 'settle', done?: () => void) {
  return withSpring(toValue, uiSpring(name), finished => {
    'worklet';
    if (finished && done) scheduleOnRN(done);
  });
}
