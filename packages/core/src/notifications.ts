import type { Agent } from './auth-state.ts';
import { PlainError } from './plain-error.ts';
import { mentionApp, recordPage, type MentionRow } from './track-mentions.ts';

export type Notification = {
	/** the record that caused it: the like, the comment, the track that features you, or the post in another app */
	uri: string;
	author: { did: string; handle?: string; displayName?: string; avatar?: string };
	/** one of `NotificationReason`; a newer server may send others, which are left out until this client knows how to say them */
	reason: string;
	subject: { uri: string; title: string };
	isRead: boolean;
	/** what the server orders and reads by */
	indexedAt: string;
	/** what was written, for a comment or a share */
	text?: string;
	/** the moment in the track a comment is pinned to */
	timestampMs?: number;
	/** for a share: the start of the NSIDs of the app it was made in, and its page there when the record says so */
	app?: string;
	url?: string;
};
export type NotificationReason = 'like' | 'feature' | 'comment' | 'share';
export type NotificationPage = { notifications: Notification[]; cursor?: string };

/** One line on the page: one person, or several who did the same thing to one track, or one person who liked several. */
export type NotificationRow = {
	key: string;
	reason: NotificationReason;
	people: Notification['author'][];
	tracks: Notification['subject'][];
	isNew: boolean;
	at: string;
	text?: string;
	/** seconds into the track, for a comment */
	moment?: number;
	/** where a share was made, and its page there when it has one */
	app?: Pick<MentionRow, 'domain' | 'icon'>;
	href?: string;
};

export type NotificationConfig = {
	apiOrigin: string;
	audience: string;
	methods: { list: string; unread: string; seen: string };
};

const HOUR = 3_600_000;
/** likes on one track share a line when they're within two days of each other, as on Bluesky */
const TOGETHER = 48 * HOUR;
/** one person going through your tracks: this many likes, each within an hour of the last, are one line */
const SPREE = 3;
/** older than this is history for the page, not news for a toast */
const NEWS = 7 * 24 * HOUR;

const known = (item: Notification): item is Notification & { reason: NotificationReason } =>
	item.reason === 'like' || item.reason === 'feature' || item.reason === 'comment' || item.reason === 'share' && !!item.app?.includes('.');

/** What only a comment or a share has. A share's words lose the link to the track, which the line already names. */
function written(item: Notification): Partial<NotificationRow> {
	if (item.reason === 'comment') return { text: item.text, moment: item.timestampMs === undefined ? undefined : Math.floor(item.timestampMs / 1000) };
	if (item.reason !== 'share') return {};
	const text = item.text?.replace(/(?:https?:\/\/)?plyr\.fm\/(?:embed\/)?track\/\S+/g, '').replace(/\s+/g, ' ').trim();
	return { text, app: mentionApp(item.app!), href: recordPage(item.uri) ?? (item.url?.startsWith('https://') ? item.url : undefined) };
}
const time = (item: { indexedAt: string }) => Date.parse(item.indexedAt);

/** `items` are newest first, and so are the rows. */
export function notificationRows(items: readonly Notification[]): NotificationRow[] {
	const list = items.filter(known);
	const sprees = new Map<Notification, number>();
	const runs = new Map<string, Notification[]>();
	let serial = 0;
	const close = (run: Notification[]) => {
		if (new Set(run.map(item => item.subject.uri)).size < SPREE) return;
		serial++;
		for (const item of run) sprees.set(item, serial);
	};
	for (const item of list) {
		if (item.reason !== 'like') continue;
		const run = runs.get(item.author.did), last = run?.at(-1);
		if (run && last && last.isRead === item.isRead && time(last) - time(item) <= HOUR) { run.push(item); continue; }
		if (run) close(run);
		runs.set(item.author.did, [item]);
	}
	for (const run of runs.values()) close(run);

	const rows: NotificationRow[] = [];
	const open = new Map<string, NotificationRow>();
	for (const item of list) {
		const spree = sprees.get(item);
		const group = spree ? `spree ${spree}` : item.reason === 'like' ? `${item.subject.uri} ${item.isRead}` : '';
		const row = group ? open.get(group) : undefined;
		if (row && (spree || Date.parse(row.at) - time(item) <= TOGETHER)) {
			if (!row.people.some(person => person.did === item.author.did)) row.people.push(item.author);
			if (!row.tracks.some(track => track.uri === item.subject.uri)) row.tracks.push(item.subject);
			continue;
		}
		const next: NotificationRow = { key: item.uri, reason: item.reason, people: [item.author], tracks: [item.subject], isNew: !item.isRead, at: item.indexedAt, ...written(item) };
		rows.push(next);
		if (group) open.set(group, next);
	}
	return rows;
}

export const personName = (person: Notification['author']) => person.displayName?.trim() || person.handle || 'someone';
const others = (count: number) => `${count} ${count === 1 ? 'other' : 'others'}`;

/** What to say about what's new since `announced`, or nothing when it's all been said or is old news. */
export function notificationToast(items: readonly Notification[], announced: string | null, now = Date.now()): { message: string; face?: string; many: boolean } | undefined {
	const since = Math.max(announced ? Date.parse(announced) || 0 : 0, now - NEWS);
	const fresh = items.filter(known).filter(item => !item.isRead && time(item) > since);
	if (!fresh.length) return;
	const people = [...new Map(fresh.map(item => [item.author.did, item.author])).values()];
	const tracks = new Map(fresh.map(item => [item.subject.uri, item.subject.title]));
	const who = people.length === 1 ? personName(people[0]) : `${personName(people[0])} and ${others(people.length - 1)}`;
	const face = people[0].avatar, many = fresh.length > 1;
	if (fresh.every(item => item.reason === 'like')) {
		const what = tracks.size === 1 ? [...tracks.values()][0] : people.length === 1 ? `${tracks.size} of your tracks` : 'your tracks';
		return { message: `${who} liked ${what}`, face, many };
	}
	if (!many) {
		const did = fresh[0].reason === 'comment' ? 'commented on' : fresh[0].reason === 'share' ? 'shared' : 'featured you on';
		return { message: `${who} ${did} ${fresh[0].subject.title}`, face, many };
	}
	return { message: `${fresh.length} new notifications`, face, many };
}

/** `now`, `12m`, `5h`, `3d`; undefined past a week, when a date says it better. */
export function shortAge(at: string, now = Date.now()): string | undefined {
	const minutes = Math.floor((now - Date.parse(at)) / 60_000);
	if (!(minutes < 7 * 24 * 60)) return undefined;
	if (minutes < 1) return 'now';
	if (minutes < 60) return `${minutes}m`;
	return minutes < 24 * 60 ? `${Math.floor(minutes / 60)}h` : `${Math.floor(minutes / (24 * 60))}d`;
}

export function createNotificationClient(agent: Agent, config: NotificationConfig) {
	async function call(lxm: string, query: Record<string, string> = {}, body?: unknown, signal?: AbortSignal): Promise<any> {
		const issued = await agent.handle(`/xrpc/com.atproto.server.getServiceAuth?${new URLSearchParams({ aud: config.audience, lxm })}`, { signal });
		const grant = issued.ok ? await issued.json() : null;
		if (typeof grant?.token !== 'string') throw new PlainError('sign in again to see your notifications.');
		const search = new URLSearchParams(query);
		const response = await fetch(`${config.apiOrigin}/xrpc/${lxm}${search.size ? `?${search}` : ''}`, {
			method: body === undefined ? 'GET' : 'POST',
			headers: { authorization: `Bearer ${grant.token}`, ...(body === undefined ? {} : { 'content-type': 'application/json' }) },
			body: body === undefined ? undefined : JSON.stringify(body), signal, redirect: 'error'
		});
		if (!response.ok) throw new Error(`notifications answered ${response.status}`);
		return body === undefined ? response.json() : undefined;
	}
	return {
		list: async (cursor?: string, signal?: AbortSignal): Promise<NotificationPage> => {
			const page = await call(config.methods.list, { limit: '50', ...(cursor ? { cursor } : {}) }, undefined, signal);
			if (!Array.isArray(page?.notifications)) throw new Error('notifications answered with something else');
			return page;
		},
		unread: async (signal?: AbortSignal): Promise<number> => Number((await call(config.methods.unread, {}, undefined, signal))?.count) || 0,
		/** everything up to and including `seenAt` is read, on every device */
		seen: (seenAt: string, signal?: AbortSignal): Promise<void> => call(config.methods.seen, {}, { seenAt }, signal)
	};
}
