import { pathPart } from './site-paths.ts';

/** apps that can open an atproto profile. the backend validates the same values (preferences.zig; a core test keeps them in step). */
export const AT_CLIENTS = [
	{ value: 'bsky', label: 'bluesky', profile: 'https://bsky.app/profile/' },
	{ value: 'blacksky', label: 'blacksky', profile: 'https://blacksky.community/profile/' },
	{ value: 'witchsky', label: 'witchsky', profile: 'https://witchsky.app/profile/' },
	{ value: 'reddwarf', label: 'red dwarf', profile: 'https://reddwarf.app/profile/' },
	// parfait puts profiles at the top level (parfait.social/<handle or did>), signed out too; it also accepts /profile/ but that's only for pasted bsky.app links.
	{ value: 'parfait', label: 'parfait', profile: 'https://parfait.social/' },
	{ value: 'pdsls', label: 'pdsls', profile: 'https://pdsls.dev/at/' }
] as const;

export type AtClient = typeof AT_CLIENTS[number];
export type AtClientName = AtClient['value'];
export const DEFAULT_AT_CLIENT: AtClientName = 'bsky';

export function isAtClient(value: unknown): value is AtClientName {
	return AT_CLIENTS.some(client => client.value === value);
}

export function atClient(value: string | undefined): AtClient {
	return AT_CLIENTS.find(client => client.value === value) ?? AT_CLIENTS[0];
}

export function profileUrl(handleOrDid: string, value: string | undefined): string {
	return atClient(value).profile + pathPart(handleOrDid);
}
