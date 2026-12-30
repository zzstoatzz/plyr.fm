import { useEffect, useRef, useState } from 'react';
import { Animated, StyleSheet, View } from 'react-native';
import { FACE_NAME, faceSpots, faceTint } from '@plyr/next-core/jam-faces';
import type { JamPeople } from '@plyr/next-core/jam-connection';
import { useFaces, type Face } from '../account/faces';
import { useAppearance } from '../appearance';
import { Cover } from '../CatalogPieces';
import { spring } from '../motion';
import { HEADER_SCALE, Text } from '../Text';

/** Everyone in the jam as a round picture, all the same size and as big as the room allows. */
export function JamFaces({ here, me, host, bare = false }: { here: JamPeople; me?: string | null; host: string; /** no names, for a page that already says whose face it is */ bare?: boolean }) {
  const theme = useAppearance();
  const [room, setRoom] = useState({ width: 0, height: 0 });
  const faces = useFaces([...here.people]);
  const more = here.count - here.people.length;
  const { size, spots } = faceSpots(here.people.length + (more > 0 ? 1 : 0), room.width, room.height);
  return <View accessibilityLabel={`${here.count} in this jam`} style={{ flex: 1 }} onLayout={event => {
    const { width, height } = event.nativeEvent.layout;
    setRoom(old => old.width === width && old.height === height ? old : { width, height });
  }}>
    {size > 0 && here.people.map((did, at) => <Spot key={did} {...spots[at]} size={size}>
      <Person did={did} face={faces[did]} size={size} name={bare ? undefined : did === me ? 'you' : faces[did]?.name ?? 'someone'} host={did === host && size > 90} away={!!here.away?.includes(did)} />
    </Spot>)}
    {size > 0 && more > 0 && <Spot key="more" {...spots[here.people.length]} size={size}>
      <View style={{ width: size, height: size, borderRadius: size / 2, alignItems: 'center', justifyContent: 'center', backgroundColor: theme.raised }}>
        <Text maxFontSizeMultiplier={1} style={{ color: theme.text, fontSize: size * 0.26, fontWeight: '700' }}>+{more}</Text>
      </View>
    </Spot>}
  </View>;
}

/** Where someone stands. They pop in once, then slide and resize as others come and go. */
function Spot({ x, y, size, children }: { x: number; y: number; size: number; children: React.ReactNode }) {
  const { reduceMotion } = useAppearance();
  const [at] = useState(() => ({ x: new Animated.Value(x), y: new Animated.Value(y), scale: new Animated.Value(1), here: new Animated.Value(reduceMotion ? 1 : 0) }));
  const drawn = useRef(size);
  useEffect(() => { spring(at.here, 1, 'soft', { reduce: reduceMotion }).start(); }, []);
  useEffect(() => {
    spring(at.x, x, 'soft', { reduce: reduceMotion }).start();
    spring(at.y, y, 'soft', { reduce: reduceMotion }).start();
    if (drawn.current !== size) {
      at.scale.setValue(drawn.current / size);
      drawn.current = size;
      spring(at.scale, 1, 'soft', { reduce: reduceMotion }).start();
    }
  }, [x, y, size]);
  const pop = at.here.interpolate({ inputRange: [0, 1], outputRange: [0.5, 1] });
  return <Animated.View style={[styles.spot, { width: size, height: size + FACE_NAME, left: -size / 2, top: -(size + FACE_NAME) / 2,
    opacity: at.here.interpolate({ inputRange: [0, 0.4], outputRange: [0, 1], extrapolate: 'clamp' }),
    transform: [{ translateX: at.x }, { translateY: at.y }, { scale: Animated.multiply(at.scale, pop) }] }]}>{children}</Animated.View>;
}

function Person({ did, face, size, name, host, away }: { did: string; face?: Face; size: number; name?: string; host: boolean; /** their app isn't connected, like a phone that's asleep */ away: boolean }) {
  const theme = useAppearance();
  const round = { width: size, height: size, borderRadius: size / 2 };
  const fontSize = Math.min(17, Math.max(13, size * 0.09)) * Math.min(theme.scale, HEADER_SCALE);
  return <View accessible accessibilityLabel={`${name ?? face?.name ?? 'someone'}${host ? ', host' : ''}${away ? ', away' : ''}`} style={{ alignItems: 'center' }}>
    <View style={[round, { boxShadow: theme.dark ? '0px 10px 30px #00000066' : '0px 10px 30px #00000033', opacity: away ? 0.4 : 1 }]}>
      {face?.avatar ? <Cover round uri={face.avatar} size={size} />
        : <View style={[round, { alignItems: 'center', justifyContent: 'center', backgroundColor: `rgb(${faceTint(did).join(',')})` }]}>
          <Text maxFontSizeMultiplier={1} style={{ color: '#fff', fontSize: size * 0.42, fontWeight: '700' }}>{[...(face?.name ?? name ?? '').replace(/^@/, '')][0] ?? ''}</Text>
        </View>}
      {/* a thin bright edge, so a dark picture stands off a dark page */}
      <View style={[StyleSheet.absoluteFill, { borderRadius: size / 2, borderWidth: 1, borderColor: '#ffffff33' }]} />
    </View>
    {name !== undefined && <View style={styles.name}>
      <Text numberOfLines={1} maxFontSizeMultiplier={theme.large ? NAME_SCALE : 1} style={{ flexShrink: 1, color: theme.text, fontSize, fontWeight: '600' }}>{name}</Text>
      {(away || host) && <Text maxFontSizeMultiplier={theme.large ? NAME_SCALE : 1} style={{ color: theme.muted, fontSize: fontSize * 0.85 }}>{away ? 'away' : 'host'}</Text>}
    </View>}
  </View>;
}

/** As much as a name can grow in the room under a face. */
const NAME_SCALE = 1.2;

const styles = StyleSheet.create({
  spot: { position: 'absolute' },
  name: { height: FACE_NAME, maxWidth: '100%', paddingTop: 6, flexDirection: 'row', alignItems: 'baseline', justifyContent: 'center', gap: 5 },
});
