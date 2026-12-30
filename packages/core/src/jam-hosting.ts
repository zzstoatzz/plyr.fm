import type { Did } from './auth-state.ts';
import type { initialJam } from './jam-playback.ts';
import type { createJamSpace } from './jam-space.ts';

export interface JamGuest { did: Did; name: string; handle: string; avatar?: string }
export interface JamHosting { open: boolean; guests: JamGuest[]; /** the names are only known to the app that invited them */ named: boolean }
type Space = ReturnType<ReturnType<typeof createJamSpace>['jamSpace']>;

/** Makes the jam's space ready to join: a guest is let in, and the recovery record written, before anyone can connect. */
export async function openJamSpace(space: Pick<Space, 'create' | 'invite' | 'publish'>, seed: NonNullable<ReturnType<typeof initialJam>>,
  { open = false, guest, check }: { open?: boolean; guest?: Did; check(): void }) {
  await space.create(open);
  check();
  if (guest) await space.invite(guest);
  const ref = seed.queue[seed.index];
  await space.publish({ recordsVersion: seed.recordsVersion, revision: 0, trackId: ref.id, cid: ref.cid, playing: seed.playing, positionMs: seed.positionMs, updatedAtMs: Date.now() });
  check();
}

const KEY = 'plyr.jam-open';

/** Who the host let into the jam they started. Whether it is public outlives a reload; the names do not. */
export function jamHosting(storage: { read(key: string): string | null | undefined; write(key: string, value: string): void }) {
  let state: (JamHosting & { room: string }) | undefined;
  const listeners = new Set<() => void>();
  const roomOf = (jam: { host: string; key: string }) => `${jam.host}~${jam.key}`;

  function read(jam: { host: string; key: string }): JamHosting {
    const room = roomOf(jam);
    if (state?.room !== room) state = { room, open: storage.read(KEY) === room, guests: [], named: false };
    return state;
  }
  function change(jam: { host: string; key: string }, next: JamHosting) {
    const room = roomOf(jam);
    state = { ...next, room };
    storage.write(KEY, next.open ? room : '');
    for (const listener of listeners) listener();
  }
  return {
    read,
    started(jam: { host: string; key: string }, { open = false, guest }: { open?: boolean; guest?: JamGuest }) {
      change(jam, { open, guests: guest ? [guest] : [], named: true });
    },
    invited(jam: { host: string; key: string }, guest: JamGuest) {
      const { open, guests, named } = read(jam);
      change(jam, { open, named, guests: [guest, ...guests.filter(item => item.did !== guest.did)] });
    },
    opened(jam: { host: string; key: string }, open: boolean) { change(jam, { ...read(jam), open }); },
    subscribe(listener: () => void) { listeners.add(listener); return () => { listeners.delete(listener); }; }
  };
}

/** Under "link copied": who it's for. No jam yet while it's still starting. */
export function linkIsFor(jam: JamHosting | undefined) {
  if (!jam) return 'starting the jam…';
  return jam.open ? 'anyone with it can join' : `send it to ${jam.guests[0]?.name ?? 'whoever you invited'}`;
}

/** One line on who can join the jam you host. */
export function whoCanJoin({ open, guests, named }: JamHosting) {
  if (open) return 'anyone with the link can join';
  const [first, ...rest] = guests;
  if (!named) return first ? `${first.name} and anyone else you invited can join` : 'people you invited can join';
  return !first ? 'nobody is invited yet' : rest.length ? `${first.name} and ${rest.length} more can join` : `${first.name} can join`;
}
