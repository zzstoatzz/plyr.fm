import { readArtistPage, type ArtistPageSettings } from '@plyr/next-core/artist-page';
import { sayFailure } from '@plyr/next-core/plain-error';
import { useEffect, useState } from 'react';
import { Switch } from 'react-native';
import { useAppearance } from '../appearance';
import { useAuth } from '../auth';
import { FieldError } from '../publishing/UploadPieces';
import { accountSettings } from '../preference-sync';
import { Heart } from '../icons';
import { SettingsRow, SettingsSection } from '../SettingsPieces';

const DETAIL = 'your likes stay public on your account; this only changes your plyr.fm page.';

/** what your page shows, kept in account settings rather than the profile record */
export function usePageSettings() {
  const { agent, accountSync } = useAuth();
  const [saved, setSaved] = useState<ArtistPageSettings>();
  const [error, setError] = useState<string>();

  useEffect(() => {
    if (!agent || !accountSync) return;
    const controller = new AbortController();
    accountSettings(agent, controller.signal)().then(
      value => { if (!controller.signal.aborted) setSaved(readArtistPage(value)); },
      failure => { if (!controller.signal.aborted) setError(sayFailure(failure, 'could not load what your page shows.')); });
    return () => controller.abort();
  }, [agent, accountSync]);

  async function save(patch: Record<string, unknown>) {
    if (!agent) return;
    setSaved(readArtistPage(await accountSettings(agent, new AbortController().signal)(patch)));
  }

  return { saved, error, canChange: !!agent && !!accountSync, save };
}

/** whether visitors of your page see your likes; saved with the rest of the profile */
export function LikesOnPage({ page, shown, disabled, change }: {
  page: ReturnType<typeof usePageSettings>; shown?: boolean; disabled: boolean; change: (shown: boolean) => void;
}) {
  const theme = useAppearance();
  return <>
    <SettingsSection title="on your page" icon={Heart}>
      <SettingsRow label="show your likes" detail={page.canChange ? DETAIL : 'sign in again to change what your page shows.'}>
        <Switch accessibilityLabel="show your likes" disabled={disabled || !page.canChange || !page.saved} value={shown ?? page.saved?.showLikes ?? false}
          thumbColor={theme.background} trackColor={{ false: theme.border, true: theme.accent }}
          ios_backgroundColor={theme.border} onValueChange={change} />
      </SettingsRow>
    </SettingsSection>
    {page.error && <FieldError>{page.error}</FieldError>}
  </>;
}
