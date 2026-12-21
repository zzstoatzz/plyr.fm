import { View } from 'react-native';
import { Action, Copy } from '../controls';
import { toast } from '../toast';
import { setBlocked } from './blocking';

/** what stands in for a blocked account's things: says so, and offers the way back */
export function BlockedNotice({ did, name, inline }: { did: string; name: string; inline?: boolean }) {
  return <View testID="blocked-notice" style={{ gap: 10, marginTop: 12, padding: inline ? 0 : 16 }}>
    <Copy live>you blocked {name}. their tracks and comments stay hidden for you.</Copy>
    <Action label={`unblock ${name}`} onPress={() => void setBlocked(did, false).catch(() => toast.error(`couldn’t unblock ${name}. try again.`))} />
  </View>;
}
