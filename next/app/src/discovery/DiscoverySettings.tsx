import { useState } from 'react';
import { Compass } from '../icons';
import { Switch, View } from 'react-native';
import { Action, Copy, Field, row } from '../controls';
import { DEFAULT_HIDDEN_TAGS, hiddenTags } from '@plyr/next-core/hidden-tags';
import { showsAi, withAi } from '@plyr/next-core/feed-preferences';
import { useAppearance } from '../appearance';
import { authorizeFeedPreferences, useAuth } from '../auth';
import { useAppPreferences } from '../preference-context';
import { SettingsRow, SettingsSection } from '../SettingsPieces';
import { Sheet } from '../Sheet';

export function DiscoverySettings() {
  const { preferences, setPreferences } = useAppPreferences();
  const { did, accountSync, feedPreferences } = useAuth();
  const theme = useAppearance();
  const [draft, setDraft] = useState<string>();
  const [error, setError] = useState<string>();
  const [grantError, setGrantError] = useState(false);
  const [limitError, setLimitError] = useState(false);
  function save(tags: string[]) {
    setPreferences({ hiddenTags: tags });
    setDraft(undefined);
    setError(undefined);
    setGrantError(false);
    setLimitError(false);
    // hidden tags are saved to your own account: ask for that once, and the change saves once it's allowed
    if (did && accountSync && !feedPreferences) void authorizeFeedPreferences().catch(() => setGrantError(true));
  }
  return <>
    <SettingsSection title="discovery" icon={Compass}>
      <SettingsRow label="show AI-made tracks" detail="tracks tagged ai stay out of latest until you turn this on. artist pages and search still show them.">
        <Switch accessibilityLabel="show AI-made tracks" value={showsAi(preferences.hiddenTags)}
          thumbColor={theme.background} trackColor={{ false: theme.border, true: theme.accent }}
          ios_backgroundColor={theme.border} onValueChange={value => { const tags = withAi(preferences.hiddenTags, value); if (tags) save(tags); else setLimitError(true); }} />
      </SettingsRow>
      <SettingsRow label="hidden tags" value={preferences.hiddenTags.join(', ') || 'none'}
        detail="keep these tags out of latest tracks. artist pages and search still show them."
        onPress={() => { setDraft(preferences.hiddenTags.join(', ')); setError(undefined); }} />
    </SettingsSection>
    {limitError && <Copy live>too many hidden tags to add the AI ones. remove a few, then try again.</Copy>}
    {grantError && <Copy live>couldn’t save this to your account. it’s kept on this device; try again.</Copy>}
    {draft !== undefined && <Sheet title="hidden tags" close={() => setDraft(undefined)}>
      <Copy>hide tracks with these tags from latest tracks. hiding ai also includes accounts labeled for AI-generated audio by plyr.fm.</Copy>
      <Field label="Tags, separated by commas" value={draft} onChangeText={setDraft} autoCapitalize="none" autoCorrect={false} multiline />
      {error && <Copy live>{error}</Copy>}
      <View style={row}>
        <Action primary label="Save hidden tags" onPress={() => {
          const tags = hiddenTags(draft.split(',').filter(tag => tag.trim()));
          if (!tags) setError('use up to 10 tags, each no longer than 200 bytes.');
          else save(tags);
        }} />
        <Action label="Show all tags" onPress={() => save([])} />
        <Action label="Restore defaults" onPress={() => save([...DEFAULT_HIDDEN_TAGS])} />
      </View>
    </Sheet>}
  </>;
}
