import type { Auth } from '@plyr/next-core/auth-state';
import type { RepoRpc } from '@plyr/next-core/publishing/repo-rpc';
import { preferenceTransport } from '@plyr/next-core/preference-transport';
import { withHiddenTagsRecord } from '@plyr/next-core/feed-preferences';
import { DEFAULT_HIDDEN_TAGS, hiddenTags } from '@plyr/next-core/hidden-tags';
import { KEEP_PLAYING_CHOSEN, savedKeepPlaying } from '@plyr/next-core/keep-playing';
import { DEFAULT_AT_CLIENT, isAtClient, type AtClientName } from '@plyr/next-core/at-clients';
import { isIconPackUri } from '@plyr/next-core/icon-packs';
import { retries } from '@plyr/next-core/retries';
import { invalidate } from '$app/navigation';
import { navigating } from '$app/state';
import { authConfig } from './auth-config';
import { wornPack } from './icon-packs/worn.svelte';

const key = 'plyr-next:prefs';
/** what is on screen now, for any account: read before first paint (app.html) and before the first load */
const activeKey = 'plyr-next:prefs:active';
export const themes = ['system', 'light', 'dark'] as const;
export const accents = [
	{ name: 'blue', color: '#6a9fff' },
	{ name: 'violet', color: '#c2a2ff' },
	{ name: 'green', color: '#66cd9d' },
	{ name: 'rose', color: '#f894b8' }
] as const;
export const scales = [
	{ name: 'compact', value: 0.9 },
	{ name: 'default', value: 1 },
	{ name: 'large', value: 1.15 },
	{ name: 'larger', value: 1.3 }
] as const;
export const fonts = [
	{ name: 'comic sans', value: 'comic-sans' },
	{ name: 'system', value: 'system' },
	{ name: 'mono', value: 'mono' },
	{ name: 'serif', value: 'serif' }
] as const;
type Font = typeof fonts[number]['value'];

type Preferences = {
	theme: typeof themes[number];
	accent: string;
	/** unset keeps the default: comic sans on desktop, the system face on phones */
	font?: Font;
	scale: number;
	hiddenTags: string[];
	playThrough: boolean;
	keepPlaying: boolean;
	tealScrobbling: boolean;
	allowComments: boolean;
	/** the app profile links open in */
	atprotoClient: AtClientName;
	/** the doodl icon pack worn in place of plyr.fm's icons; '' for plyr.fm's own */
	iconPack: string;
	/** repaint a pack's drawings in the accent color, or leave them as drawn */
	iconColors: 'accent' | 'drawn';
};

const defaults: Preferences = {
	theme: 'system', accent: accents[0].color, font: undefined, scale: 1, hiddenTags: DEFAULT_HIDDEN_TAGS, playThrough: true, keepPlaying: true, tealScrobbling: false, allowComments: false, atprotoClient: DEFAULT_AT_CLIENT, iconPack: '', iconColors: 'drawn'
};
type Account = {
	key: string;
	controller: AbortController;
	request?: ReturnType<typeof preferenceTransport>;
	pending: Partial<Preferences>;
	busy: boolean;
	/** when the account's saved settings last arrived; 0 when the latest try failed */
	syncedAt: number;
	retry: ReturnType<typeof retries>;
};

export const prefs = $state({ ...defaults, ...(typeof localStorage === 'undefined' ? {} : decode(read(activeKey))) });
let account: Account | undefined;
let tealVerified = false;
export function scrobblingEnabled() { return prefs.tealScrobbling && !!account && (!account.request || tealVerified); }

export async function confirmScrobblingConsent(): Promise<boolean> {
	const current = account;
	if (!current || !scrobblingEnabled()) return false;
	try {
		const confirmed = current.request
			? decode(await current.request(), true).tealScrobbling === true
			: decode(read(current.key).prefs).tealScrobbling !== false;
		return account === current && confirmed && scrobblingEnabled();
	} catch { return false; }
}

function decode(value: unknown, remote = false): Partial<Preferences> {
	if (!value || typeof value !== 'object') return {};
	const { theme, accent, font, scale, playThrough, keepPlaying, tealScrobbling, allowComments, atprotoClient, iconPack, iconColors } = value as Record<string, unknown>;
	const result: Partial<Preferences> = {};
	if (theme === 'system' || theme === 'light' || theme === 'dark') result.theme = theme;
	if (typeof accent === 'string' && /^#[0-9a-f]{6}$/i.test(accent)) result.accent = accent.toLowerCase();
	if (fonts.some(option => option.value === font)) result.font = font as Font;
	const hidden = hiddenTags((value as Record<string, unknown>).hiddenTags);
	if (hidden) result.hiddenTags = hidden;
	if (typeof scale === 'number') {
		const value = remote ? scale / 100 : scale;
		if (remote ? scales.some(scale => scale.value === value) : value >= 0.9 && value <= 2) result.scale = value;
	}
	if (typeof playThrough === 'boolean') result.playThrough = playThrough;
	const saved = savedKeepPlaying(keepPlaying, remote || read(KEEP_PLAYING_CHOSEN).chosen === true);
	if (saved !== undefined) result.keepPlaying = saved;
	if (typeof tealScrobbling === 'boolean') result.tealScrobbling = tealScrobbling;
	if (typeof allowComments === 'boolean') result.allowComments = allowComments;
	if (isAtClient(atprotoClient)) result.atprotoClient = atprotoClient;
	if (iconPack === '' || isIconPackUri(iconPack)) result.iconPack = iconPack;
	if (iconColors === 'accent' || iconColors === 'drawn') result.iconColors = iconColors;
	return result;
}

function read(key: string): Record<string, unknown> {
	try {
		const data: unknown = JSON.parse(localStorage.getItem(key) ?? '{}');
		if (data && typeof data === 'object') return data as Record<string, unknown>;
	} catch {}
	return {};
}

function write(key: string, value: object) {
	try { localStorage.setItem(key, JSON.stringify(value)); } catch {}
}

function apply(value: Partial<Preferences>) {
	const hidden = JSON.stringify(prefs.hiddenTags);
	Object.assign(prefs, value);
	if (JSON.stringify(prefs.hiddenTags) !== hidden) void reloadLists();
	const root = document.documentElement;
	if (prefs.theme === 'system') delete root.dataset.theme;
	else root.dataset.theme = prefs.theme;
	root.dataset.accent = prefs.accent;
	if (prefs.font) root.dataset.font = prefs.font;
	else delete root.dataset.font;
	root.style.setProperty('--custom-accent', prefs.accent);
	root.style.fontSize = prefs.scale === 1 ? '' : `${prefs.scale * 100}%`;
	write(activeKey, prefs);
	void wearPack();
}

/** Reloads what hidden tags filter. SvelteKit drops a page change that is under way when this starts, so it waits its turn. */
async function reloadLists() {
	// a page change says it is under way only after a few microtasks
	await new Promise(resolve => setTimeout(resolve));
	let last: typeof navigating.complete = null;
	while (navigating.complete && navigating.complete !== last) await (last = navigating.complete).catch(() => {});
	await invalidate('app:hidden-tags');
}

async function wearPack() {
	// a pack that's only on this device stays on until you pick another
	const local = wornPack()?.uri.startsWith('draft:') ? wornPack()!.uri : '';
	if (!prefs.iconPack && !wornPack()) return;
	const { takeOff, wear } = await import('./icon-packs/wear');
	if (prefs.iconPack || local) await wear(prefs.iconPack || local, prefs);
	else takeOff();
}

async function sync() {
	const current = account;
	if (!current?.request || current.busy) return;
	current.busy = true;
	const patch = current.pending;
	try {
		const { scale, ...fields } = patch;
		const changed = Object.keys(patch).length > 0;
		const remote = decode(await current.request(changed ? { ...fields, ...(scale === undefined ? {} : { scale: Math.round(scale * 100) }) } : undefined), true);
		if (account !== current) return;
		tealVerified = remote.tealScrobbling === true;
		const pending = { ...current.pending };
		for (const field of Object.keys(patch) as (keyof Preferences)[]) {
			if (pending[field] === patch[field]) delete pending[field];
		}
		current.pending = pending;
		apply({ ...remote, ...pending });
		write(current.key, { prefs, pending });
		current.busy = false;
		current.syncedAt = Date.now();
		current.retry.stop();
		if (Object.keys(pending).length) void sync();
	} catch {
		current.busy = false;
		current.syncedAt = 0;
		if (account === current) current.retry.again();
	}
}

function refresh() {
	account?.retry.stop();
	void sync();
}

/** back on screen: pick up what changed on another device, or what didn't arrive before */
function seen() {
	if (document.visibilityState === 'visible' && account && Date.now() - account.syncedAt > 5 * 60_000) refresh();
}

function leave() {
	account?.controller.abort();
	account?.retry.stop();
	account = undefined;
}

type Signed = Pick<Auth<RepoRpc>, 'did' | 'agent' | 'rpc' | 'accountSync' | 'feedPreferences'>;

export function restorePrefs({ did, agent, rpc, accountSync, feedPreferences }: Signed) {
	leave();
	tealVerified = false;
	const local = { ...defaults, ...decode(read(key)) };
	if (!did) {
		apply(local);
		return;
	}
	const cacheKey = `${key}:${did}`;
	const cached = read(cacheKey);
	const controller = new AbortController();
	account = {
		key: cacheKey, controller, pending: decode(cached.pending), busy: false, syncedAt: 0, retry: retries(sync),
		request: agent && accountSync ? withHiddenTagsRecord(preferenceTransport(agent, authConfig, controller.signal), rpc && feedPreferences ? { rpc, did, collection: authConfig.NSID.preferences } : null, () => prefs.hiddenTags) : undefined
	};
	apply({ ...local, ...decode(cached.prefs), ...account.pending });
	void sync();
}

/** the teal.fm switch as this browser last had it for an account, signed in or not */
export function scrobblingChoice(did: string) {
	const cached = read(`${key}:${did}`);
	return { unsent: decode(cached.pending).tealScrobbling, saved: decode(cached.prefs).tealScrobbling };
}

export function setPrefs(patch: Partial<Preferences>) {
	if (patch.keepPlaying !== undefined) write(KEEP_PLAYING_CHOSEN, { chosen: true });
	apply(patch);
	if (!account) {
		write(key, prefs);
		return;
	}
	account.pending = { ...account.pending, ...patch };
	write(account.key, { prefs, pending: account.pending });
	void sync();
}

export function mountPrefs() {
	window.addEventListener('online', refresh);
	document.addEventListener('visibilitychange', seen);
	return () => {
		window.removeEventListener('online', refresh);
		document.removeEventListener('visibilitychange', seen);
		leave();
	};
}
