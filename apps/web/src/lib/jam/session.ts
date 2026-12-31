import { initialJam } from '@plyr/next-core/jam-playback';
import { openJamSpace, type JamGuest } from '@plyr/next-core/jam-hosting';
import { PlainError } from '@plyr/next-core/plain-error';
import { auth } from '$lib/auth';
import { player } from '$lib/player.svelte';
import { hosting } from './hosting.svelte';

async function hostSpace(key: string) {
	const { did, agent } = auth.getAuth();
	if (!did || !agent) throw new PlainError('sign in to start a jam.');
	const [{ jamSpace, joinJam }, { P256Keypair }] = await Promise.all([import('$lib/jam-space'), import('@atproto/crypto')]);
	const check = () => { if (auth.getAuth().agent !== agent) throw new PlainError('account changed. try again.'); };
	check();
	const space = jamSpace(agent, did, did, key, { fetch: (url, init) => fetch(url, init), keypair: () => P256Keypair.create() });
	return { room: { host: did, key }, agent, space, joinJam, check };
}

/** Turns what's playing, queue and position included, into a jam. The caller picks its key, so the link is known before there's a jam. */
export async function startJam(key: string, { open, guest }: { open?: boolean; guest?: JamGuest }) {
	const { room, agent, space, joinJam, check } = await hostSpace(key);
	const capture = () => player.current && player.canEditPublicQueue ? initialJam(player.current, {
		tracks: player.queue, index: player.index, duration: player.length || player.duration, position: player.position, playing: player.playing
	}) : null;
	const seed = capture();
	if (!seed) throw new PlainError('this track can’t be shared in a jam.');
	await openJamSpace(space, seed, { open, guest: guest?.did, check });
	hosting.started(room, { open, guest });
	// the music kept going while the space was made, and goes on into the jam
	await player.joinJam(room, named => { check(); return joinJam({ agent }, room.host, room.key, () => named(capture() ?? seed)); }, check, true);
}

export async function inviteToJam(key: string, guest: JamGuest) {
	const { space, room } = await hostSpace(key);
	await space.invite(guest.did);
	hosting.invited(room, guest);
}

export async function openJam(key: string, open: boolean) {
	const { space, room } = await hostSpace(key);
	await space.setOpen(open);
	hosting.opened(room, open);
}
