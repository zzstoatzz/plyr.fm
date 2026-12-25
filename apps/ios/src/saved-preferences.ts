import { DEFAULT_AT_CLIENT } from '@plyr/next-core/at-clients';
import { DEFAULT_HIDDEN_TAGS, hiddenTags } from '@plyr/next-core/hidden-tags';
import { KEEP_PLAYING_CHOSEN, savedKeepPlaying } from '@plyr/next-core/keep-playing';
import type { PersonalPreferences } from './preference-sync';
import { readLocal, writeLocal } from './storage';

export type Preferences = PersonalPreferences & { volume: number };

const KEY = 'plyr-next:prefs';
const DEFAULTS: Preferences = {
	theme: 'system', accent: '#6a9fff', font: 'comic-sans', keepPlaying: true, playThrough: true, tealScrobbling: false, allowComments: false, volume: 1, scale: 1, hiddenTags: DEFAULT_HIDDEN_TAGS, atprotoClient: DEFAULT_AT_CLIENT, iconPack: '', iconColors: 'drawn'
};

function keepPlayingChosen() {
	return readLocal(KEEP_PLAYING_CHOSEN) === 'true';
}

/** this device's own settings, used signed out */
export function devicePreferences(): Preferences {
	try {
		const local = JSON.parse(readLocal(KEY) ?? '{}');
		return { ...DEFAULTS, ...local, tealScrobbling: false, allowComments: false, hiddenTags: hiddenTags(local?.hiddenTags) ?? DEFAULT_HIDDEN_TAGS, keepPlaying: savedKeepPlaying(local?.keepPlaying, keepPlayingChosen()) ?? DEFAULTS.keepPlaying };
	} catch {
		return DEFAULTS;
	}
}

export function saveDevicePreferences(patch: Partial<Preferences>) {
	writeLocal(KEY, JSON.stringify({ ...devicePreferences(), ...patch }));
}

/** an account's settings as this device last knew them, with the changes its account host hasn't been sent yet */
export function accountPreferencesHere(did: string): { preferences: Preferences; pending: Partial<PersonalPreferences> } {
	const local = devicePreferences();
	try {
		const cached = JSON.parse(readLocal(`${KEY}:${did}`) ?? 'null');
		if (cached) return {
			preferences: { ...local, ...cached.preferences, volume: local.volume, hiddenTags: hiddenTags(cached.preferences?.hiddenTags) ?? DEFAULT_HIDDEN_TAGS, keepPlaying: savedKeepPlaying(cached.preferences?.keepPlaying, keepPlayingChosen()) ?? local.keepPlaying },
			pending: cached.pending ?? {}
		};
	} catch {
		/* Discard unreadable preference cache. */
	}
	return { preferences: local, pending: {} };
}

export function saveAccountPreferences(did: string, { volume: _, ...preferences }: Preferences, pending: Partial<PersonalPreferences>) {
	writeLocal(`${KEY}:${did}`, JSON.stringify({ preferences, pending }));
}
