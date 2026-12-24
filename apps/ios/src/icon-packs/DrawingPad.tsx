import { useEffect, useState } from 'react';
import { Modal, View } from 'react-native';
import { WebView } from '@expo/dom-webview';
import { SafeAreaProvider, SafeAreaView } from 'react-native-safe-area-context';
import { padMessage, padUrl, type FreshDoodle } from '@plyr/next-core/icon-packs';
import { useAppearance } from '../appearance';
import { useLayer } from '../behaviors/use-layer';
import { Copy } from '../controls';
import { BarButton } from '../Sheet';

/** doodl's own pad over the whole screen, so a stroke never drags a sheet away. The drawing comes back when they tap "use it". */
export function DrawingPad({ title, close, onDrawn }: { title: string; close: () => void; onDrawn: (drawing: FreshDoodle) => void }) {
  const theme = useAppearance();
  const [state, setState] = useState<'opening' | 'slow' | 'ready'>('opening');
  useLayer(true);
  useEffect(() => {
    const slow = setTimeout(() => setState(now => now === 'opening' ? 'slow' : now), 8000);
    return () => clearTimeout(slow);
  }, []);
  function received(event: { nativeEvent: { data: string } }) {
    const said = padMessage(event.nativeEvent.data);
    if (said === 'ready') setState('ready');
    else if (said) onDrawn(said);
  }
  // the pad has no background, so what's around it matches the web view's own
  const paper = theme.dark ? '#000000' : '#ffffff';
  const source = { uri: padUrl({ theme: theme.dark ? 'dark' : 'light', accent: theme.accent, onAccent: theme.onAccent }) };
  return <Modal visible presentationStyle="fullScreen" animationType={theme.reduceMotion ? 'none' : 'slide'} accessibilityLabel={title} onRequestClose={close}>
    <SafeAreaProvider>
      <SafeAreaView style={{ flex: 1, backgroundColor: paper }}>
        <View style={{ alignItems: 'flex-start', paddingHorizontal: 8 }}><BarButton label="cancel" onPress={close} /></View>
        {state === 'slow' ? <View style={{ paddingHorizontal: 20, paddingBottom: 12 }}><Copy live>the drawing pad isn't answering. go back and try again, or pick a drawing.</Copy></View> : null}
        <WebView source={source} onMessage={received} bounces={false} scrollEnabled={false} style={{ flex: 1, marginHorizontal: 16, backgroundColor: paper }} />
      </SafeAreaView>
    </SafeAreaProvider>
  </Modal>;
}
