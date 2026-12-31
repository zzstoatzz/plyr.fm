import { Pressable, View } from 'react-native';
import { deviceName, isHandheld } from '@plyr/next-core/device-label';
import { playOnRows } from '@plyr/next-core/play-on';
import { clock } from '@plyr/next-core/chapters';
import { useAppearance } from './appearance';
import { DeviceMobile, Devices, Laptop, Waveform } from './icons';
import { usePlayback, usePlaybackTime } from './playback';
import { Sheet } from './Sheet';
import { Text } from './Text';

/** The "play on" sheet: every open plyr.fm on this account, and a tap moves the sound there. Same list as the web dock's. */
export function PlayOnSheet({ close }: { close: () => void }) {
  const theme = useAppearance();
  const player = usePlayback();
  const time = usePlaybackTime();
  const self = player.devices.find(device => device.clientId === player.clientId)?.label || 'phone';
  const rows = playOnRows(player.devices, { clientId: player.clientId, holder: player.holder, playing: player.playingAnywhere, self: `this ${self}` })
    .map(row => ({ ...row, detail: row.holds ? row.playing ? 'playing' : 'paused' : row.here ? `listen here, from ${clock(time)}` : 'open, not playing' }));
  return <Sheet title="play on" close={close}>
    <View style={{ gap: 4 }}>
      {rows.map(row => {
        const Glyph = isHandheld(row.label) ? DeviceMobile : Laptop;
        const color = row.holds ? theme.accent : theme.text;
        return <Pressable key={row.connectionId} accessibilityRole="button" accessibilityLabel={`play on ${row.name}, ${row.detail}`} accessibilityState={{ selected: row.holds }}
          onPress={() => { player.playOn(row.clientId); close(); }}
          style={({ pressed }) => ({ minHeight: 60, flexDirection: 'row', alignItems: 'center', gap: 14, paddingHorizontal: 12, paddingVertical: 10, borderRadius: 14,
            backgroundColor: row.holds ? `${theme.accent}22` : pressed ? theme.surface : 'transparent' })}>
          <Glyph size={26} color={color} />
          <View style={{ flex: 1, minWidth: 0 }}>
            <Text numberOfLines={1} style={{ color, fontSize: 17 * theme.scale, fontWeight: '700' }}>{row.name}</Text>
            <Text numberOfLines={1} style={{ color: row.holds ? color : theme.muted, fontSize: 14 * theme.scale }}>{row.detail}</Text>
          </View>
          {row.holds && <Waveform size={20} color={color} />}
        </Pressable>;
      })}
    </View>
  </Sheet>;
}

/** Now playing's bar while another open device holds the sound: which one, and a way to bring it here. */
export function PlayingElsewhereBar({ openList }: { openList: () => void }) {
  const theme = useAppearance();
  const player = usePlayback();
  const elsewhere = player.elsewhere;
  if (!elsewhere) return null;
  const name = deviceName(elsewhere.label);
  const state = elsewhere.playing ? 'playing' : 'paused';
  return <View testID="playing-elsewhere" style={{ flexDirection: theme.large ? 'column' : 'row', alignItems: theme.large ? 'stretch' : 'center', borderRadius: 14, backgroundColor: theme.accent }}>
    <Pressable accessibilityRole="button" accessibilityLabel={`${state} on ${name}. choose where to listen`} onPress={openList}
      style={{ flexGrow: 1, flexShrink: 1, flexBasis: theme.large ? 'auto' : 0, minHeight: 48, flexDirection: 'row', alignItems: 'center', gap: 10, paddingLeft: 14 }}>
      <Devices size={20} color={theme.onAccent} flat />
      <Text numberOfLines={1} style={{ flex: 1, color: theme.onAccent, fontSize: 15 * theme.scale }}>{state} on <Text style={{ fontWeight: '700', color: theme.onAccent }}>{name}</Text></Text>
    </Pressable>
    <Pressable accessibilityRole="button" accessibilityLabel="listen here" onPress={player.listenHere} hitSlop={4}
      style={{ minHeight: 48, justifyContent: 'center', paddingHorizontal: 14 }}>
      <Text style={{ color: theme.onAccent, fontSize: 13 * theme.scale, fontWeight: '700' }}>listen here</Text>
    </Pressable>
  </View>;
}
