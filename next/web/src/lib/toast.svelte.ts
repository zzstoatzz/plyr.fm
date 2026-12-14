import { toastStore, type Toast as StoredToast } from '@plyr/next-core/toast-store';

export type { ToastType } from '@plyr/next-core/toast-store';
export interface ToastAction { label: string; run: () => void }
export type Toast = StoredToast<ToastAction>;

const store = toastStore<ToastAction>(0);

class Toasts {
	/** oldest first, so the newest sits nearest the dock */
	items = $state.raw<Toast[]>([]);
	constructor() { store.subscribe(() => { this.items = [...store.snapshot()].reverse(); }); }
	add = store.add;
	update = store.update;
	dismiss = store.dismiss;
	dismissKey = store.dismissKey;
	success = store.success;
	info = store.info;
	warning = store.warning;
	error = store.error;
}

export const toast = new Toasts();
