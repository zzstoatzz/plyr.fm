import { useEffect, useRef, useState } from 'react';
import { Platform } from 'react-native';
import NativeSlider, { type SliderProps } from '@react-native-community/slider';
import { useAppearance } from './appearance';
import { createSliderDrag } from './slider-drag';

export default function Slider({ onSlidingStart, onValueChange, onSlidingComplete, ...props }: SliderProps) {
  const theme = useAppearance();
  const [round, setRound] = useState(0);
  const complete = useRef(onSlidingComplete);
  complete.current = onSlidingComplete;
  const [drag] = useState(() => createSliderDrag(value => complete.current?.(value), () => { if (Platform.OS === 'ios') setRound(round => round + 1); }));
  useEffect(() => drag.dispose, [drag]);
  return <NativeSlider key={round} minimumTrackTintColor={theme.accent} maximumTrackTintColor={theme.border} thumbTintColor={theme.accent} {...props}
    onTouchStart={drag.touch} onTouchEnd={drag.lift} onTouchCancel={drag.lift}
    onSlidingStart={value => { drag.start(value); onSlidingStart?.(value); }}
    onValueChange={value => { drag.move(value); onValueChange?.(value); }}
    onSlidingComplete={value => { drag.end(); onSlidingComplete?.(value); }} />;
}
