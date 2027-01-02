import { createNotificationClient, notificationToast, type Notification } from '@plyr/next-core/notifications';
import { goto } from '$app/navigation';
import { resolve } from '$app/paths';
import { page } from '$app/state';
import { apiOrigin } from '$lib/api';
import { auth } from '$lib/auth';
import { authConfig } from '$lib/auth-config';
import { blockedSet } from '$lib/blocked-accounts';
import { toast } from '$lib/toast.svelte';

const EVERY = 120_000;
/** coming back to the tab asks again, unless it was asked just now */
const AGAIN = 20_000;
const key = (did: string) => `plyr-next:notified:${did}`;
const onPage = () => page.url.pathname === resolve('/notifications');

export function notificationClient() {
	const { agent, notifications: allowed } = auth.getAuth();
	return agent && allowed ? createNotificationClient(agent, { apiOrigin, audience: authConfig.MODERATION_AUDIENCE, methods: authConfig.NOTIFICATION_METHODS }) : undefined;
}

/** people you've blocked don't get a line or a toast */
export const visible = (items: Notification[]) => { const blocked = blockedSet(); return items.filter(item => !blocked.has(item.author.did)); };

/** Whether there's anything new, and the toast that says so the first time it's seen on this device. */
class Notifications {
	unread = $state(false);
	/** goes up when something arrives while the page is open, so it can read the list again */
	arrived = $state(0);
	#asked = 0;
	#count = 0;

	async check(): Promise<void> {
		const { did, agent } = auth.getAuth(), client = notificationClient();
		if (!did || !client) return;
		const current = () => auth.getAuth().agent === agent;
		this.#asked = Date.now();
		try {
			const count = await client.unread();
			if (!current()) return;
			if (!count) { this.#count = 0; this.unread = false; return; }
			// the server stops counting at 100, so past that the same number can hold something new
			if (count === this.#count && count < 100) return;
			const items = visible((await client.list()).notifications);
			if (!current()) return;
			this.#count = count;
			if (onPage()) { this.arrived++; return; }
			this.unread = items.some(item => !item.isRead);
			this.#say(did, items);
		} catch { /* asked again in a while; nothing was pressed, so nothing is said */ }
	}

	#say(did: string, items: Notification[]) {
		let announced: string | null = null;
		try { announced = localStorage.getItem(key(did)); } catch {}
		const news = notificationToast(items, announced);
		if (!news) return;
		try { localStorage.setItem(key(did), items[0].indexedAt); } catch {}
		toast.add(news.message, 'info', 6000, { label: news.many ? 'see all' : 'see it', face: news.face ?? '', run: () => { void goto(resolve('/notifications')); } }, 'notifications');
	}

	/** the page showed everything up to `seenAt` */
	async seen(seenAt: string) {
		this.unread = false;
		this.#count = 0;
		toast.dismissKey('notifications');
		await notificationClient()?.seen(seenAt).catch(() => {});
	}

	watch() {
		let agent = auth.getAuth().agent;
		const look = () => { if (document.visibilityState === 'visible' && Date.now() - this.#asked > AGAIN) void this.check(); };
		const stop = auth.subscribe(() => {
			const next = auth.getAuth().agent;
			if (next === agent) return;
			agent = next;
			this.#count = this.#asked = 0;
			this.unread = false;
			look();
		});
		look();
		const timer = setInterval(look, EVERY);
		document.addEventListener('visibilitychange', look);
		return () => { stop(); clearInterval(timer); document.removeEventListener('visibilitychange', look); };
	}
}

export const notifications = new Notifications();
