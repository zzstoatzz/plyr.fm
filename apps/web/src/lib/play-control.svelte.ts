import { playState, pressDoes, pressPlay, type PlayContext, type PlayerNow, type PlayState } from '@plyr/next-core/play-context';
import type { Track } from '@plyr/next-core/api';
import { player } from './player.svelte';

function now(): PlayerNow {
	return {
		current: player.current,
		station: player.liveStation?.slug,
		inJam: !!player.jam,
		jamNext: player.jamNext,
		playing: player.liveStation ? player.liveListening : player.playingAnywhere,
		starting: player.starting
	};
}

/** Where this context stands in the player. Read it inside `$derived` or markup so it follows playback. */
export function contextState(context: PlayContext): PlayState {
	return playState(context, now());
}

/** What pressing it does, so what it shows: in a jam, songs are added to everyone's queue. */
export const contextPress = (context: PlayContext) => pressDoes(context, now());

/** Every play affordance goes through here: the context on air pauses or resumes, anything else starts, or joins the line in a jam. */
export function pressContext(context: PlayContext, start: () => void) {
	const does = contextPress(context);
	// a search result is only its address, so it starts by fetching its track; `play` puts that one in line
	const tracks = context.kind === 'station' ? [] : context.tracks ?? [];
	if ((does === 'add' || does === 'added') && tracks.length > 1) { player.addToJam(tracks as readonly Track[] as Track[]); return; }
	pressPlay(contextState(context), { toggle: () => player.toggle(), start });
}
