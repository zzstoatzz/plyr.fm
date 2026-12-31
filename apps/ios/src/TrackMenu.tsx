import type { ReactNode } from 'react';
import { PencilSimple as Pencil, ListPlus, Playlist as PlaylistIcon, SignIn as LogIn, ArrowLeft, SkipForward, UserCircle } from './icons';
import { useState } from 'react';
import { Platform, View } from 'react-native';
import { useRouter, type Href } from 'expo-router';
import type { Track } from '@plyr/next-core/api';
import { isPrivateTrack } from '@plyr/next-core/track-access';
import { useAuth } from './auth';
import { ActionRow, HeldRows, RowBreak } from './ActionRow';
import { TrackPlaylistPicker } from './collections/TrackPlaylistPicker';
import { ShareLink } from './ShareLink';
import { TrackLikes } from './TrackLikes';
import { usePlaybackActions } from './playback';
import { Sheet, type Anchor, type Lift } from './Sheet';
import { DownloadAction } from './downloads/DownloadAction';
import { artistName } from './CatalogPieces';
import { ReportForm, reportTitle } from './moderation/ReportForm';
import { BlockRow, ReportRow } from './moderation/SafetyRows';
import { SleepTimerChoices, SleepTimerRow } from './sleep-timer';

/** `sleepTimer`: now playing's menu, which leads with the sleep timer. */
export function TrackMenu({ track, close, actions, returnTo, anchor, lift, sleepTimer }: { track: Track; close: () => void; actions?: ReactNode; returnTo?: string; anchor?: Anchor; lift?: Lift; sleepTimer?: boolean }) {
  const { did } = useAuth();
  const player = usePlaybackActions();
  const router = useRouter();
  const [playlists, setPlaylists] = useState(false);
  const [download, setDownload] = useState(false);
  const [reporting, setReporting] = useState(false);
  const [sleep, setSleep] = useState(false);
  const [destination, setDestination] = useState<Href>();
  function finishNavigation() {
    if (!destination) return;
    close();
    router.push(destination);
  }
  function reconnect() {
    const login: Href = { pathname: '/login', params: { return_to: `/track/${track.id}` } };
    if (Platform.OS === 'ios') setDestination(login);
    else { close(); router.push(login); }
  }
  function go(href: Href) {
    if (Platform.OS === 'ios') setDestination(href);
    else { close(); router.push(href); }
  }
  const edit: Href = { pathname: '/edit-track/[id]', params: { id: track.id } };
  if (sleep) return <Sheet title="sleep timer" close={close} anchor={anchor} lift={lift}>
    <View style={{ gap: 0 }}>
      <ActionRow icon={ArrowLeft} label="back" onPress={() => setSleep(false)} />
      <SleepTimerChoices track={track} done={close} />
    </View>
  </Sheet>;
  const timerRow = sleepTimer && <SleepTimerRow onPress={() => setSleep(true)} />;
  if (isPrivateTrack(track)) return <Sheet title="private track" close={close} visible={!destination} onDismiss={finishNavigation} anchor={anchor} lift={lift}>
    <HeldRows>
    {timerRow}
    <ActionRow icon={ListPlus} label="add to private queue" onPress={() => { player.enqueue(track); close(); }} />
    {did === track.artist.did && <ActionRow icon={Pencil} label="edit track" onPress={() => go(edit)} />}
    </HeldRows>
  </Sheet>;
  const artist = artistName(track);
  if (reporting) return <Sheet title={reportTitle('track', track.metadata.title)} close={close} visible={!destination} onDismiss={finishNavigation}>
    <ReportForm subject={track.record.uri} kind="track" name={track.metadata.title} owner={artist} done={close} />
  </Sheet>;
  return <Sheet title={playlists && did ? 'add to playlist' : download ? 'download' : 'track options'} close={close} visible={!destination} onDismiss={finishNavigation} anchor={anchor} lift={lift}>

    <View style={{ gap: 0 }}>
      {playlists && did ? <>
        <ActionRow icon={ArrowLeft} label="back" onPress={() => setPlaylists(false)} />
        <TrackPlaylistPicker key={did} track={track} done={close} />
      </> : <HeldRows form={download}>
        {!download && <>
        {timerRow}
        <ActionRow icon={SkipForward} label="play next" onPress={() => { player.playNext(track); close(); }} />
        <ActionRow icon={ListPlus} label="add to queue" onPress={() => { player.enqueue(track); close(); }} />
        <RowBreak />
        {did ? <ActionRow icon={PlaylistIcon} label="add to playlist" onPress={() => setPlaylists(true)} /> :
          <ActionRow icon={LogIn} label="sign in to save" href={{ pathname: '/login', params: { return_to: `/track/${track.id}` } }} onPress={close} />}
        </>}
        <DownloadAction key={track.record.uri} track={track} reconnect={reconnect} expanded={download} onExpand={setDownload} done={close} />
        {!download && <>
        <TrackLikes track={track} menu returnTo={returnTo} onNavigate={close} />
        {did === track.artist.did && <ActionRow icon={Pencil} label="edit track"
          href={Platform.OS === 'ios' ? undefined : `/edit-track/${track.id}`}
          onPress={Platform.OS === 'ios' ? () => setDestination(`/edit-track/${track.id}`) : close} />}
        <RowBreak />
        <ShareLink menu path={`/track/${encodeURIComponent(track.id)}`} />
        <ActionRow icon={UserCircle} label="go to artist" onPress={() => go({ pathname: '/u/[handle]', params: { handle: track.artist.profile.handle || track.artist.did } })} />
        {actions}
        {did && did !== track.artist.did && <RowBreak />}
        {did !== track.artist.did && <ReportRow label="report this track" onPress={() => setReporting(true)} />}
        <BlockRow did={track.artist.did} name={artist} done={close} />
        </>}
      </HeldRows>}
    </View>
  </Sheet>;
}
