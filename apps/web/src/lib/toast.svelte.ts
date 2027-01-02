import { toastStore, type Toast as StoredToast } from '@plyr/next-core/toast-store';

export type { ToastType } from '@plyr/next-core/toast-store';
/** stays: it happens right here, so it isn't drawn as a way to somewhere else */
export interface ToastAction { label: string; run: () => void; stays?: boolean; /** whoever it's about, in place of the icon; '' when they have no picture */ face?: string }
export type Toast = StoredToast<ToastAction>;

const store = toastStore<ToastAction>(0);

class Toasts {
	/** newest first, so the newest sits nearest the edge the messages come in from */
	items = $state.raw<Toast[]>([]);
	constructor() { store.subscribe(() => { this.items = [...store.snapshot()]; }); }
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
