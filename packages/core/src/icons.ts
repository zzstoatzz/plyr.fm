/**
 * plyr.fm's icons, named for the job they do rather than the picture they show, so web and iOS
 * mean the same thing by a name. These are the ones an icon pack can stand in for, in the order
 * someone making a pack sees them. Packs store these names: never rename or reuse one.
 * Icons for deleting, removing, reporting, blocking, locks, buying and accounts aren't here on purpose.
 */
export const ICON_GROUPS = [
	{ name: 'getting around', icons: ['home', 'search', 'library', 'upload', 'radio', 'atlas', 'stats', 'settings'] },
	{ name: 'player', icons: ['play', 'pause', 'previous', 'next', 'shuffle', 'repeat', 'queue', 'volume', 'muted', 'devices'] },
	{ name: 'tracks', icons: ['like', 'liked', 'comment', 'share', 'download', 'add_to_queue', 'add_to_playlist', 'more'] },
	{ name: 'everyday', icons: ['add', 'close', 'done', 'edit', 'refresh'] }
] as const;
export type SwappableIcon = typeof ICON_GROUPS[number]['icons'][number];
