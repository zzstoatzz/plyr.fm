/** What the bar above a page says. A `name` is the page's only title; a `kind` is a quiet label over a page whose own title is below it. */
export type ScreenHeader = { name?: string; kind?: string; /** the page runs up into the bar instead of stopping at a line */ open?: boolean };

export const TAB_ROOTS: Record<string, string> = { '(home)': '/', '(search)': '/search', '(library)': '/library', '(publish)': '/upload', '(you)': '/portal' };

const HEADERS: Record<string, ScreenHeader> = {
  '/': { name: 'plyr.fm' }, '/search': { name: 'search' }, '/library': { name: 'library' }, '/upload': { name: 'upload' }, '/portal': { name: 'you' },
  '/atlas': { name: 'atlas', open: true }, '/create-album': { name: 'upload album' }, '/delete-account': { name: 'delete account' }, '/get-paid': { name: 'get paid' },
  '/icon-packs': { name: 'icon packs' }, '/liked': { name: 'liked tracks' }, '/playlists': { name: 'playlists' }, '/queue': { name: 'queue' },
  '/radio': { name: 'radio' }, '/settings': { name: 'settings' }, '/stats': { name: 'stats' },
  '/playlist/new': { kind: 'new playlist' },
  // the sign-in card, and the sheets these pages open, say it themselves
  '/login': { open: true }, '/edit-profile': { open: true }, '/who-can-listen': { open: true },
};
const KINDS: Record<string, ScreenHeader> = {
  '/album': { kind: 'album' }, '/edit-track': { kind: 'edit track' }, '/icon-packs': { kind: 'icon pack' }, '/jam': { kind: 'jam', open: true },
  '/playlist': { kind: 'playlist' }, '/radio': { name: 'radio' }, '/track': { kind: 'track' }, '/u': { kind: 'artist' }, '/who-can-listen': { open: true },
};

export function screenHeader(path: string): ScreenHeader {
  return HEADERS[path] ?? KINDS[/^\/[^/]+(?=\/.)/.exec(path)?.[0] ?? ''] ?? { name: 'not found' };
}
