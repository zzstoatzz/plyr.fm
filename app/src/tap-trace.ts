import { Keyboard, type GestureResponderEvent } from 'react-native';

export const trace = (what: string) => console.log(`TAP ${Math.round(performance.now())} ${what}`);
for (const name of ['keyboardWillShow', 'keyboardDidShow', 'keyboardWillHide', 'keyboardDidHide', 'keyboardWillChangeFrame'] as const) {
  Keyboard.addListener(name, event => trace(`${name} top=${event?.endCoordinates?.screenY} h=${event?.endCoordinates?.height}`));
}
const at = (event: GestureResponderEvent) => `${Math.round(event.nativeEvent.pageX)},${Math.round(event.nativeEvent.pageY)}`;
export const tapTrace = (who: string) => ({
  onTouchStart: (event: GestureResponderEvent) => trace(`${who} touch start ${at(event)}`),
  onTouchEnd: (event: GestureResponderEvent) => trace(`${who} touch end ${at(event)}`),
  onTouchCancel: () => trace(`${who} touch cancel`),
  onResponderGrant: () => trace(`${who} took the tap`),
  onResponderRelease: () => trace(`${who} released the tap`),
  onResponderTerminate: () => trace(`${who} lost the tap`),
});
export const pressTrace = (who: string) => ({
  onPressIn: () => trace(`${who} press in`), onPressOut: () => trace(`${who} press out`),
  onTouchStart: () => trace(`${who} row touch start`), onTouchCancel: () => trace(`${who} row touch cancel`),
});
