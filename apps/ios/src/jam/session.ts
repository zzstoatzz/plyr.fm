import { useSyncExternalStore } from 'react';
import { P256Keypair } from '@atproto/crypto';
import { jamHosting, openJamSpace, type JamGuest } from '@plyr/next-core/jam-hosting';
import { initialJam, jamTrack } from '@plyr/next-core/jam-playback';
import { JamNotStarted, parseJamTrackSnapshot, type InitialJam } from '@plyr/next-core/jam-space';
import type { JamNeed } from '@plyr/next-core/jam-records';
import { PlainError } from '@plyr/next-core/plain-error';
import { api } from '../api-client';
import { login } from '../auth';
import { getAuth, type Did } from '../auth-state';
import { coordinatorHeaders } from '../coordinator-origin';
import { atTheDoor, jamSpace, joinJam } from '../jam-space';
import type { usePlayback, usePlaybackClock } from '../playback';
import { deviceStore } from '../storage';
import { updateApp } from '../update-app';

type Player = ReturnType<typeof usePlayback>;
type Clock = ReturnType<typeof usePlaybackClock>;
interface Room { host: Did; key: string }

const hosting = jamHosting(deviceStore);

/** Who can join a jam this account hosts. */
export function useHostedJam(jam: { host: string; key: string } | undefined) {
  return useSyncExternalStore(hosting.subscribe, () => jam && hosting.read(jam));
}

function spaceFor({ host, key }: Room) {
  const { did, agent } = getAuth();
  if (!did || !agent) throw new PlainError('sign in to join this jam.');
  return jamSpace(agent, did, host, key, { fetch: (url, init) => fetch(url, init), keypair: () => P256Keypair.create() });
}

/** The account a jam was opened with; every later step stops if it has changed. */
function account() {
  const { did, agent } = getAuth();
  if (!did || !agent) throw new PlainError('sign in to start a jam.');
  return { did, check() { if (getAuth().agent !== agent) throw new PlainError('account changed. try again.'); } };
}

function capture(player: Player, clock: Clock) {
  return { tracks: player.queue, index: player.index, duration: player.status.duration, position: player.seekPreview ?? clock.get(), playing: player.isPlaying() };
}

/** Turns what's playing, queue and position included, into a jam. */
export async function startJam(player: Player, clock: Clock, key: string, { open, guest }: { open?: boolean; guest?: JamGuest }) {
  const { did, check } = account();
  const heard = () => player.current && !player.privatePlayback && !player.live ? initialJam(player.current, capture(player, clock)) : null;
  const seed = heard();
  if (!seed) throw new PlainError('this track can’t be shared in a jam.');
  const room = { host: did, key };
  await openJamSpace(spaceFor(room), seed, { open, guest: guest?.did, check });
  hosting.started(room, { open, guest });
  const now = heard() ?? seed; // the music kept going while the space was made
  player.joinJam({ ...room, admit: named => { check(); return joinJam(getAuth(), did, key, () => named(now), coordinatorHeaders); } });
}

export async function inviteToJam(key: string, guest: JamGuest) {
  const room = { host: account().did, key };
  await spaceFor(room).invite(guest.did);
  hosting.invited(room, guest);
}

export async function openJam(key: string, open: boolean) {
  const room = { host: account().did, key };
  await spaceFor(room).setOpen(open);
  hosting.opened(room, open);
}

/** Gets this account what it needs to add songs to the jam it's in. The jam plays on meanwhile. */
export const meetNeed = (need: JamNeed) => need === 'update' ? updateApp() : login(account().did);

/** Who's in a jam and what's on, for someone its host let in, without joining. */
export const jamDoor = (room: Room) => atTheDoor(getAuth(), room.host, room.key, coordinatorHeaders);

/** Joins from a link. A jam the service no longer holds comes back at the track it was on, once its host is there. */
export function enterJam(player: Player, room: Room) {
  const { did, check } = account();
  const heard = { id: player.current?.id, duration: player.status.duration };
  const recover = async (): Promise<InitialJam> => {
    const snapshot = parseJamTrackSnapshot(await spaceFor(room).read());
    const track = await api.track(snapshot.trackId);
    const ref = jamTrack(track, heard.id === track.id ? heard.duration : undefined);
    if (!ref) throw new PlainError('couldn’t restore the jam’s track.');
    return { queue: [ref], index: 0, playing: snapshot.playing, positionMs: Math.min(ref.durationMs, snapshot.positionMs), recordsVersion: snapshot.recordsVersion };
  };
  player.joinJam({ ...room, admit: async named => {
    check();
    try { return await joinJam(getAuth(), room.host, room.key, undefined, coordinatorHeaders); }
    catch (error) { if (!(error instanceof JamNotStarted) || did !== room.host) throw error; }
    const initial = await recover();
    check();
    return joinJam(getAuth(), room.host, room.key, named(initial), coordinatorHeaders);
  } });
}
