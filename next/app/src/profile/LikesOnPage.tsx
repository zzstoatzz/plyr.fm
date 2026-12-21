import { readArtistPage } from '@plyr/next-core/artist-page';
import { sayFailure } from '@plyr/next-core/plain-error';
import { useEffect, useRef, useState } from 'react';
import { Switch } from 'react-native';
import { useAppearance } from '../appearance';
import { useAuth } from '../auth';
import { getAuth } from '../auth-state';
import { FieldError } from '../publishing/UploadPieces';
import { accountSettings } from '../preference-sync';
import { Heart } from '../icons';
import { SettingsRow, SettingsSection } from '../SettingsPieces';

const DETAIL = 'your likes stay public on your account; this only changes your plyr.fm page.';

/** whether visitors of your page see your likes; saved with your account as soon as it changes */
export function LikesOnPage() {
  const { did, agent, accountSync } = useAuth();
  const theme = useAppearance();
  const [shown, setShown] = useState<boolean>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const request = useRef<AbortController | undefined>(undefined);

  useEffect(() => {
    if (!agent || !accountSync) return;
    const controller = new AbortController();
    request.current = controller;
    accountSettings(agent, controller.signal)().then(
      value => setShown(readArtistPage(value).showLikes),
      failure => { if (!controller.signal.aborted) setError(sayFailure(failure, 'could not load what your page shows.')); });
    return () => controller.abort();
  }, [agent, accountSync]);

  async function change(value: boolean) {
    const controller = request.current;
    if (!agent || !controller || busy) return;
    setBusy(true);
    setError(undefined);
    try {
      const saved = readArtistPage(await accountSettings(agent, controller.signal)({ showLikes: value })).showLikes;
      if (!controller.signal.aborted && getAuth().did === did) setShown(saved);
    } catch (failure) {
      if (!controller.signal.aborted) setError(sayFailure(failure, 'could not save what your page shows.'));
    } finally {
      if (!controller.signal.aborted) setBusy(false);
    }
  }

  return <>
    <SettingsSection title="on your page" icon={Heart}>
      <SettingsRow label="show your likes" detail={accountSync ? DETAIL : 'sign in again to change what your page shows.'}>
        <Switch accessibilityLabel="show your likes" disabled={!accountSync || shown === undefined || busy} value={shown ?? false}
          thumbColor={theme.background} trackColor={{ false: theme.border, true: theme.accent }}
          ios_backgroundColor={theme.border} onValueChange={value => void change(value)} />
      </SettingsRow>
    </SettingsSection>
    {error && <FieldError>{error}</FieldError>}
  </>;
}
