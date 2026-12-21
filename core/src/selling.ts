import { PlainError } from './plain-error.ts';
import type { Artist, ListSummary, Page, Track } from './api.ts';
import { isPrivateTrack } from './track-access.ts';
import { readStores, type Store } from './access/stores.ts';

// "sell your music" for now: the artist points listeners at wherever they
// already sell. plyr never sees the payment, so an offer is a link to open,
// never an entitlement. a provider plyr can verify (Atmosphere Money) becomes
// another `provider` here and in the access decider, not a new shape.

export type Provider = 'link';

export interface Offer {
  provider: Provider;
  /** at-uri of the release or track this sells */
  subject: string;
  url: string;
  /** smallest currency unit, display only */
  amount?: number;
  currency?: string;
}

export interface StoredOffer { subject: string; url: string; amount?: number; currency?: string }
export interface SellingSettings { supportUrl: string; buyLinks: StoredOffer[]; stores: Store[] }

const MAX_LINK = 512;
export const MAX_OFFERS = 200;

/** an https link a listener can open: what the backend also accepts */
export function sellingLink(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  const text = value.trim();
  if (text.length > MAX_LINK || !/^https:\/\//i.test(text) || /[\s\u0000-\u001f\u007f-￿]/.test(text)) return undefined;
  try {
    const url = new URL(text);
    if (url.protocol !== 'https:' || url.username || url.password || !url.hostname.includes('.')) return undefined;
    return text;
  } catch { return undefined; }
}

/** a pasted link, forgiving a missing https:// */
export function normalizeLink(text: string): string | undefined {
  const trimmed = text.trim();
  if (!trimmed) return undefined;
  return sellingLink(/^[a-z][a-z0-9+.-]*:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`);
}

const STORES: [RegExp, string][] = [
  [/(^|\.)bandcamp\.com$/, 'Bandcamp'],
  [/(^|\.)ko-fi\.com$/, 'ko-fi'],
  [/(^|\.)patreon\.com$/, 'Patreon'],
  [/(^|\.)buymeacoffee\.com$/, 'Buy Me a Coffee'],
  [/(^|\.)liberapay\.com$/, 'Liberapay'],
  [/(^|\.)gumroad\.com$/, 'Gumroad'],
  [/(^|\.)itch\.io$/, 'itch.io'],
  [/(^|\.)paypal\.(com|me)$/, 'PayPal'],
  [/^github\.com$/, 'GitHub Sponsors'],
  [/(^|\.)subvert\.fm$/, 'Subvert'],
  [/(^|\.)mirlo\.space$/, 'Mirlo'],
  [/(^|\.)atprotofans\.com$/, 'atprotofans'],
];

/** "Bandcamp" for a bandcamp link, otherwise the bare host */
export function storeName(url: string): string {
  let host = '';
  try { host = new URL(url).hostname.toLowerCase().replace(/^www\./, ''); } catch { return 'the web'; }
  return STORES.find(([pattern]) => pattern.test(host))?.[1] ?? host;
}

/** "on Bandcamp". a price stored by older builds isn't shown: plyr.fm can't check it, so it would go stale. */
export function offerLabel(offer: Pick<Offer, 'url'>): string {
  return `on ${storeName(offer.url)}`;
}

const CURRENCY = /^[A-Z]{3}$/;

function stored(value: unknown): StoredOffer | undefined {
  if (!value || typeof value !== 'object') return undefined;
  const item = value as Record<string, unknown>;
  const url = sellingLink(item.url);
  if (typeof item.subject !== 'string' || !item.subject.startsWith('at://') || !url) return undefined;
  const priced = Number.isSafeInteger(item.amount) && (item.amount as number) >= 0 && typeof item.currency === 'string' && CURRENCY.test(item.currency);
  return { subject: item.subject, url, ...(priced ? { amount: item.amount as number, currency: item.currency as string } : {}) };
}

/** the artist's public offers, from the artist read */
export function artistOffers(artist: Pick<Artist, 'offers'> | undefined): Offer[] {
  const list = Array.isArray(artist?.offers) ? artist.offers : [];
  return list.flatMap(item => { const offer = stored(item); return offer ? [{ provider: 'link' as const, ...offer }] : []; });
}

/** the first offer for any of these subjects, in the order given */
export function offerFor(artist: Pick<Artist, 'offers'> | undefined, subjects: (string | undefined | null)[]): Offer | undefined {
  const offers = artistOffers(artist);
  for (const subject of subjects) {
    const found = subject && offers.find(offer => offer.subject === subject);
    if (found) return found;
  }
  return undefined;
}

/** a track names its album by title only: the artist's album with that name */
export function albumNamed<Album extends Pick<ListSummary, 'metadata'>>(name: string | null | undefined, albums: Album[]): Album | undefined {
  const wanted = name?.trim().toLowerCase();
  return wanted ? albums.find(album => album.metadata.name?.trim().toLowerCase() === wanted) : undefined;
}

export function supportLink(artist: Pick<Artist, 'support_url'> | undefined): string | undefined {
  return sellingLink(artist?.support_url ?? undefined);
}

/** the selling part of the account's settings */
export function readSelling(preferences: unknown): SellingSettings {
  const value = preferences && typeof preferences === 'object' ? preferences as Record<string, unknown> : {};
  const buyLinks = Array.isArray(value.buyLinks) ? value.buyLinks.flatMap(item => { const offer = stored(item); return offer ? [offer] : []; }) : [];
  return { supportUrl: sellingLink(value.supportUrl) ?? '', buyLinks, stores: readStores(value) };
}

/** one release's buy link set, replaced, or removed when url is empty */
export function withBuyLink(links: StoredOffer[], next: StoredOffer | { subject: string; url?: undefined }): StoredOffer[] {
  const rest = links.filter(link => link.subject !== next.subject);
  return next.url ? [...rest, next as StoredOffer].slice(0, MAX_OFFERS) : rest;
}

export interface Release { uri: string; title: string; kind: string; group: 'album' | 'track'; art?: string }

const MAX_RELEASE_PAGES = 20;

async function every<T>(load: (cursor?: string) => Promise<Page<T>>): Promise<T[]> {
  const items: T[] = [];
  let cursor: string | undefined;
  for (let page = 0; page < MAX_RELEASE_PAGES; page++) {
    const next = await load(cursor);
    items.push(...next.data);
    if (!next.has_more || !next.next_cursor) break;
    cursor = next.next_cursor;
  }
  return items;
}

/** everything an artist could sell: albums first, then public tracks, the whole catalog */
export async function sellableReleases(read: {
  albums: (cursor?: string) => Promise<Page<ListSummary>>;
  tracks: (cursor?: string) => Promise<Page<Track>>;
}): Promise<Release[]> {
  const [albums, tracks] = await Promise.all([every(read.albums), every(read.tracks)]);
  return [
    ...albums.map((album): Release => ({ uri: album.record.uri, title: album.metadata.name || 'untitled album', kind: `album · ${album.metrics.member_count} ${album.metrics.member_count === 1 ? 'track' : 'tracks'}`, group: 'album', art: album.media?.artwork?.url })),
    ...tracks.filter(track => !isPrivateTrack(track)).map((track): Release => ({ uri: track.record.uri, title: track.metadata.title, kind: track.metadata.album ? `track on ${track.metadata.album}` : 'single', group: 'track', art: track.media.artwork?.url })),
  ];
}

/** the buy-link picker: releases without a link yet, of one group, whose title holds every typed word */
export function findReleases(releases: Release[], links: Pick<StoredOffer, 'subject'>[], query: string, group?: Release['group']): Release[] {
  const taken = new Set(links.map(link => link.subject));
  const words = query.toLocaleLowerCase().split(/\s+/).filter(Boolean);
  return releases.filter(release => !taken.has(release.uri) && (!group || release.group === group)
    && words.every(word => release.title.toLocaleLowerCase().includes(word)));
}

/** the releases that have a buy link, each with its offer, in the order the links were added */
export function linkedReleases(releases: Release[], links: StoredOffer[]): { release: Release; offer: StoredOffer }[] {
  const byUri = new Map(releases.map(release => [release.uri, release]));
  return links.flatMap(offer => { const release = byUri.get(offer.subject); return release ? [{ release, offer }] : []; });
}

/** adds or replaces one release's buy link through the settings call, keeping the rest */
export async function addBuyLink(settings: (patch?: Record<string, unknown>) => Promise<unknown>, subject: string, link: Omit<StoredOffer, 'subject'> | undefined) {
  const { buyLinks } = readSelling(await settings());
  if (!link && !buyLinks.some(item => item.subject === subject)) return;
  if (link && buyLinks.length >= MAX_OFFERS && !buyLinks.some(item => item.subject === subject)) throw new PlainError(`you have ${MAX_OFFERS} buy links already. remove one in settings first`);
  await settings({ buyLinks: withBuyLink(buyLinks, link ? { subject, ...link } : { subject }) });
}
