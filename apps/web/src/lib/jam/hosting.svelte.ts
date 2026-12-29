import { jamHosting } from '@plyr/next-core/jam-hosting';

export const hosting = jamHosting({
	read(key) { try { return localStorage.getItem(key); } catch { return null; } },
	write(key, value) { try { localStorage.setItem(key, value); } catch { /* this tab still knows */ } }
});

let changes = $state(0);
hosting.subscribe(() => { changes++; });

/** Who can join a jam this account hosts; follows changes when read inside a component. */
export function hostedJam(jam: { host: string; key: string }) {
	void changes;
	return hosting.read(jam);
}
