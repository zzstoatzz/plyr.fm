import { resolve } from '$app/paths';
import { playlistIdFromUri, trackIdFromUri, type StatsPeople } from '@plyr/next-core/api';
import { trackHref } from '$lib/tracks';

export type Person = { did: string; name: string; avatar?: string; href: string };
export type TrackInfo = { uri: string; title: string; artist: string; image?: string; href: string };

export function person(people: StatsPeople, did: string): Person {
	const profile = people.profiles[did];
	const handle = profile?.handle && profile.handle !== 'handle.invalid' ? profile.handle : undefined;
	return {
		did,
		name: profile?.display_name?.trim() || handle || 'someone',
		avatar: profile?.avatar ?? undefined,
		href: resolve('/(app)/u/[actor]', { actor: handle ?? did })
	};
}

export function trackInfo(people: StatsPeople, uri: string): TrackInfo {
	const info = people.track_info[uri];
	return {
		uri,
		title: info?.title || 'untitled',
		artist: info?.artist || '',
		image: info?.image ?? undefined,
		href: trackHref({ id: trackIdFromUri(uri), legacy_id: null })
	};
}

export function playlist(people: StatsPeople, uri: string) {
	return { uri, name: people.list_names[uri] || 'untitled playlist', href: resolve('/(app)/playlist/[id]', { id: playlistIdFromUri(uri) }) };
}

export const count = (value: number, unit: [string, string]) => `${value.toLocaleString()} ${value === 1 ? unit[0] : unit[1]}`;
