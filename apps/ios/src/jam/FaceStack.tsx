import { View } from 'react-native';
import { faceTint } from '@plyr/next-core/jam-faces';
import { useFaces } from '../account/faces';
import { useAppearance } from '../appearance';
import { Cover } from '../CatalogPieces';
import { Text } from '../Text';

/** A few people as small overlapping round pictures. */
export function FaceStack({ people, away = [], size = 18, most = 3 }: { people: readonly string[]; away?: readonly string[]; size?: number; most?: number }) {
  const theme = useAppearance();
  const shown = people.slice(0, most);
  const faces = useFaces(shown);
  const round = { width: size, height: size, borderRadius: size / 2 };
  return <View accessibilityElementsHidden importantForAccessibility="no-hide-descendants" style={{ flexDirection: 'row' }}>
    {shown.map((did, at) => <View key={did} style={[round, { marginLeft: at ? size * -0.28 : 0, boxShadow: `0px 0px 0px 1.5px ${theme.background}`, backgroundColor: theme.background }]}>
      <View style={[round, { overflow: 'hidden', opacity: away.includes(did) ? 0.45 : 1 }]}>
        {faces[did]?.avatar ? <Cover round uri={faces[did].avatar} size={size} />
          : <View style={[round, { alignItems: 'center', justifyContent: 'center', backgroundColor: `rgb(${faceTint(did).join(',')})` }]}>
            <Text maxFontSizeMultiplier={1} style={{ color: '#fff', fontSize: size * 0.5, fontWeight: '700' }}>{[...(faces[did]?.name ?? '').replace(/^@/, '')][0] ?? ''}</Text>
          </View>}
      </View>
    </View>)}
  </View>;
}
