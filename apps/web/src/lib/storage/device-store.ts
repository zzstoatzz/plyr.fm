import type { DeviceStore } from '@plyr/next-core/checked-today';

/** Browser storage that can be missing, full or refused (private windows): then nothing is remembered. */
const browserStore = (area: () => Storage): DeviceStore => ({
	read(key) { try { return area().getItem(key); } catch { return null; } },
	write(key, value) { try { area().setItem(key, value); } catch { /* not remembered */ } }
});

/** kept on this device */
export const deviceStore = browserStore(() => localStorage);
/** kept through a reload, gone with the tab */
export const tabStore = browserStore(() => sessionStorage);
