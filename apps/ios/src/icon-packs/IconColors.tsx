import { View } from 'react-native';
import { Choice } from '../AccountPieces';
import { row } from '../controls';
import { useAppPreferences } from '../preference-context';

export function IconColors() {
  const { preferences, setPreferences } = useAppPreferences();
  return <View style={row}>
    {([['accent', 'match my accent'], ['drawn', 'as drawn']] as const).map(([value, label]) =>
      <Choice key={value} label={label} selected={preferences.iconColors === value} onPress={() => setPreferences({ iconColors: value })} />)}
  </View>;
}
