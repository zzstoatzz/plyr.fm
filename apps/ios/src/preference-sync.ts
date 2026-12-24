import { preferenceTransport } from '@plyr/next-core/preference-transport';
import { withHiddenTagsRecord, type PreferenceRecord } from '@plyr/next-core/feed-preferences';
import type { Agent } from './auth-state';
import { JAM_COORDINATOR_URL, JAM_JOIN_METHOD, JAM_SERVICE_AUDIENCE } from './auth-config';
import { hiddenTags } from '@plyr/next-core/hidden-tags';
import { isIconPackUri } from '@plyr/next-core/icon-packs';
import { isAtClient, type AtClientName } from '@plyr/next-core/at-clients';

export interface PersonalPreferences {
	theme: 'system' | 'light' | 'dark';
	accent: string;
	font: 'comic-sans' | 'system' | 'mono' | 'serif';
	keepPlaying: boolean;
	playThrough: boolean;
	tealScrobbling: boolean;
	/** artist setting: listeners may leave timed comments on your tracks */
	allowComments: boolean;
	scale: number;
	hiddenTags: string[];
	/** the app profile links open in */
	atprotoClient: AtClientName;
	/** the icon pack worn in place of plyr.fm's icons; '' for plyr.fm's own */
	iconPack: string;
	iconColors: 'accent' | 'drawn';
}

export function decodePreferences(value: unknown): Partial<PersonalPreferences> {
	if (!value || typeof value !== 'object') return {};
	const v = value as Record<string, unknown>;
	const prefs: Partial<PersonalPreferences> = {};
	if (v.theme === 'system' || v.theme === 'light' || v.theme === 'dark') prefs.theme = v.theme;
	if (typeof v.accent === 'string' && /^#[0-9a-f]{6}$/i.test(v.accent)) prefs.accent = v.accent;
	if (v.font === 'comic-sans' || v.font === 'system' || v.font === 'mono' || v.font === 'serif') prefs.font = v.font;
	if (typeof v.keepPlaying === 'boolean') prefs.keepPlaying = v.keepPlaying;
	if (typeof v.playThrough === 'boolean') prefs.playThrough = v.playThrough;
	if (typeof v.tealScrobbling === 'boolean') prefs.tealScrobbling = v.tealScrobbling;
	if (typeof v.allowComments === 'boolean') prefs.allowComments = v.allowComments;
	if (isAtClient(v.atprotoClient)) prefs.atprotoClient = v.atprotoClient;
	if (v.iconPack === '' || isIconPackUri(v.iconPack)) prefs.iconPack = v.iconPack;
	if (v.iconColors === 'accent' || v.iconColors === 'drawn') prefs.iconColors = v.iconColors;
	const hidden = hiddenTags(v.hiddenTags);
	if (hidden) prefs.hiddenTags = hidden;
	if (v.scale === 90 || v.scale === 100 || v.scale === 115 || v.scale === 130) prefs.scale = v.scale / 100;
	return prefs;
}

export function accountPreferences(agent: Agent, signal: AbortSignal, record: PreferenceRecord | null, onDevice: () => string[]) {
	const call = withHiddenTagsRecord(preferenceTransport(agent, { JAM_COORDINATOR_URL, JAM_JOIN_METHOD, JAM_SERVICE_AUDIENCE }, signal), record, onDevice);

	return {
		read: async () => decodePreferences(await call()),
		async write({ scale, ...fields }: Partial<PersonalPreferences>) {
			return decodePreferences(await call({ ...fields, ...(scale === undefined ? {} : { scale: Math.round(scale * 100) }) }));
		}
	};
}

/** the raw account settings call, for settings that aren't personal preferences (selling) */
export function accountSettings(agent: Agent, signal: AbortSignal) {
	return preferenceTransport(agent, { JAM_COORDINATOR_URL, JAM_JOIN_METHOD, JAM_SERVICE_AUDIENCE }, signal);
}
