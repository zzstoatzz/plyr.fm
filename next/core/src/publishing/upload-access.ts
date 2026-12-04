import { formatPrice, parsePrice, priceText, readRule, type Rule } from '../access/policy.ts';
import { normalizeLink } from '../selling.ts';
import type { BuyLink, DownloadPolicy } from '../pds.ts';

// who can listen to a track: everyone (open), people you choose (closed with
// ways in: the record stays public and its audio sits in a space those ways
// open), or only you (closed with none: the private library). see access/audience.ts.

export const UPLOAD_CURRENCY = 'USD';
export type WayDraft =
  | { kind: 'supporter' }
  | { kind: 'signedIn' }
  | { kind: 'purchase'; price: string }
  | { kind: 'members'; people: string }
  /** bought in a store the artist connected: one per product */
  | { kind: 'receipt'; provider: string; storefront: string; product: string };
export type WayKind = WayDraft['kind'];
type ReceiptDraft = Extract<WayDraft, { kind: 'receipt' }>;
/** `bought` is "people who bought it" ticked, before the artist has said where */
export interface AccessDraft { closed: boolean; ways: WayDraft[]; bought?: true }

export const OPEN: AccessDraft = { closed: false, ways: [] };
/** the order ways are offered and listed in */
export const WAY_KINDS: readonly WayKind[] = ['receipt', 'purchase', 'supporter', 'signedIn', 'members'];
type PlainKind = Exclude<WayKind, 'receipt'>;

export function newWay(kind: PlainKind): WayDraft {
  return kind === 'purchase' ? { kind, price: '' } : kind === 'members' ? { kind, people: '' } : { kind };
}

const order = (ways: WayDraft[]) => ways.sort((a, b) => WAY_KINDS.indexOf(a.kind) - WAY_KINDS.indexOf(b.kind));

/** a way with that kind added in its place, or the list unchanged when it's already there */
export function addWay(ways: readonly WayDraft[], kind: PlainKind): WayDraft[] {
  if (ways.some(way => way.kind === kind)) return [...ways];
  return order([...ways, newWay(kind)]);
}

const isBuying = (way: WayDraft) => way.kind === 'purchase' || way.kind === 'receipt';

/** whether "people who bought it" is ticked */
export const buying = (access: AccessDraft) => !!access.bought || access.ways.some(isBuying);

/** tick or untick "people who bought it"; unticking drops every place they could buy it */
export function setBuying(access: AccessDraft, on: boolean): AccessDraft {
  const { bought: _, ...rest } = access;
  return on ? { ...rest, bought: true } : { ...rest, ways: access.ways.filter(way => !isBuying(way)) };
}

/** tick or untick one way that isn't a store product */
export function setWay(access: AccessDraft, kind: PlainKind, on: boolean): AccessDraft {
  const ways = on ? addWay(access.ways, kind) : access.ways.filter(way => way.kind !== kind);
  return kind === 'purchase' && on ? { ...access, ways, bought: true } : { ...access, ways };
}

export const sameProduct = (way: WayDraft, product: { provider: string; product: string }) =>
  way.kind === 'receipt' && way.provider === product.provider && way.product === product.product;

/** tick or untick a product in a connected store under "people who bought it" */
export function setReceipt(access: AccessDraft, product: Omit<ReceiptDraft, 'kind'>, on: boolean): AccessDraft {
  const rest = access.ways.filter(way => !sameProduct(way, product));
  return { ...access, bought: true, ways: on ? order([...rest, { kind: 'receipt', provider: product.provider, storefront: product.storefront, product: product.product }]) : rest };
}

export function people(text: string): string[] {
  return [...new Set(text.split(/[\s,]+/).map(name => name.replace(/^@/, '')).filter(Boolean))];
}

/** what's wrong with a way as typed, said at the field */
export function wayProblem(way: WayDraft, currency = UPLOAD_CURRENCY): string | undefined {
  if (way.kind === 'purchase' && !parsePrice(way.price, currency)) return 'enter a price, like 5 or 4.99.';
  if (way.kind === 'members' && !people(way.people).length) return 'add at least one handle, like name.bsky.social.';
  return undefined;
}

export function accessProblem(access: AccessDraft, currency = UPLOAD_CURRENCY): string | undefined {
  if (!access.closed) return undefined;
  if (access.bought && !access.ways.some(isBuying)) return 'pick where people buy it.';
  for (const way of access.ways) { const problem = wayProblem(way, currency); if (problem) return problem; }
  return undefined;
}

/** an only-you upload goes to the private library, not to a space */
export const onlyYou = (access: AccessDraft) => access.closed && !access.ways.length && !access.bought;

/** the rules a closed upload writes; handles become dids through `resolve` */
export async function accessRules(access: AccessDraft, resolve: (handle: string) => Promise<string>, currency = UPLOAD_CURRENCY): Promise<Rule[]> {
  if (!access.closed) return [];
  const problem = accessProblem(access, currency);
  if (problem) throw new Error(problem);
  const rules: Rule[] = [];
  for (const way of access.ways) {
    if (way.kind === 'purchase') rules.push({ kind: 'purchase', amount: parsePrice(way.price, currency)!, currency });
    else if (way.kind === 'members') rules.push({ kind: 'members', members: [...new Set(await Promise.all(people(way.people).map(resolve)))] });
    else if (way.kind === 'receipt') rules.push({ kind: 'receipt', provider: way.provider, storefront: way.storefront, product: way.product });
    else rules.push({ kind: way.kind });
  }
  return rules;
}

/** rules as far as they can be known before handles resolve, for the listener preview */
export function previewRules(access: AccessDraft, currency = UPLOAD_CURRENCY): { rule: Rule }[] {
  return access.ways.flatMap((way): { rule: Rule }[] => {
    if (way.kind === 'purchase') { const amount = parsePrice(way.price, currency); return amount ? [{ rule: { kind: 'purchase' as const, amount, currency } }] : []; }
    if (way.kind === 'members') return [{ rule: { kind: 'members' as const, members: people(way.people) } }];
    if (way.kind === 'receipt') return [{ rule: { kind: 'receipt' as const, provider: way.provider, storefront: way.storefront, product: way.product } }];
    return [{ rule: { kind: way.kind } }];
  });
}

/** the floating bar's line: "everyone", "only you", "people you choose · supporters · $5 to buy" */
export function accessSummary(access: AccessDraft, currency = UPLOAD_CURRENCY): { label: string; detail?: string } {
  if (!access.closed) return { label: 'everyone' };
  if (onlyYou(access)) return { label: 'only you' };
  const stores = access.ways.filter(way => way.kind === 'receipt').length;
  const parts = access.ways.filter(way => way.kind !== 'receipt').map(way => {
    if (way.kind === 'supporter') return 'supporters';
    if (way.kind === 'signedIn') return 'anyone signed in';
    if (way.kind === 'members') { const count = people(way.people).length; return count === 1 ? '1 person' : `${count} people`; }
    const amount = way.kind === 'purchase' ? parsePrice(way.price, currency) : undefined;
    return amount ? `${formatPrice(amount, currency).replace(/[.,]00(?=\D*$)/, '')} to buy` : 'buyers';
  });
  if (stores) parts.unshift('bought in your store');
  return { label: 'people you choose', detail: parts.join(' · ') };
}

/** a saved draft's access; one that can't be read comes back as only you, never open and never with a way the artist didn't pick */
export function readAccessDraft(value: unknown): AccessDraft {
  const unreadable: AccessDraft = { closed: true, ways: [] };
  if (!value || typeof value !== 'object') return unreadable;
  const { closed, ways } = value as Record<string, unknown>;
  if (typeof closed !== 'boolean' || !Array.isArray(ways)) return unreadable;
  const read: WayDraft[] = [];
  for (const way of ways) {
    if (!way || typeof way !== 'object') continue;
    const { kind, price, people: names, provider, storefront, product } = way as Record<string, unknown>;
    if (kind === 'supporter' || kind === 'signedIn') read.push({ kind });
    else if (kind === 'purchase' && typeof price === 'string') read.push({ kind, price });
    else if (kind === 'members' && typeof names === 'string') read.push({ kind, people: names });
    else if (kind === 'receipt') {
      const rule = readRule({ kind, provider, storefront, product });
      if (rule?.kind === 'receipt') read.push({ kind, provider: rule.provider, storefront: rule.storefront, product: rule.product });
    }
  }
  const bought = closed && (value as Record<string, unknown>).bought === true ? { bought: true as const } : {};
  return { closed, ways: closed ? read : [], ...bought };
}

/** a queued upload's rules back in the form, when it's reopened to edit */
export function accessFromRules(rules: readonly Rule[] | undefined, currency = UPLOAD_CURRENCY): AccessDraft {
  if (!rules?.length) return { ...OPEN };
  const ways: WayDraft[] = [];
  for (const rule of rules) {
    if (rule.kind === 'purchase') ways.push({ kind: 'purchase', price: rule.currency === currency ? priceText(rule.amount, currency) : '' });
    else if (rule.kind === 'members') ways.push({ kind: 'members', people: rule.members.join(' ') });
    else if (rule.kind === 'receipt') ways.push({ kind: 'receipt', provider: rule.provider, storefront: rule.storefront, product: rule.product });
    else ways.push({ kind: rule.kind });
  }
  return { closed: true, ways: order(ways) };
}

/** who can download, as the upload form offers it */
export const DOWNLOAD_CHOICES: readonly { value: DownloadPolicy; title: string; detail: string }[] = [
  { value: 'open', title: 'free download', detail: 'anyone who can listen can download the original.' },
  { value: 'ask', title: 'free, but ask for support first', detail: 'the download shows your support and buy links before it starts.' },
  { value: 'supporters', title: 'supporters only', detail: 'people with a verified payment to you can download it.' },
  { value: 'off', title: 'no downloads', detail: 'only you can download it. people can still record what they hear.' },
];

/** the download choices a track can have: a closed track's file stays in its space, where only supporter downloads reach it */
export function downloadChoices(access: AccessDraft) {
  return access.closed ? DOWNLOAD_CHOICES.filter(choice => choice.value === 'supporters' || choice.value === 'off') : DOWNLOAD_CHOICES;
}

/** the download setting in effect: what the artist picked, if this track can have it, else its default */
export function downloadsFor(access: AccessDraft, picked: DownloadPolicy | undefined, plyrStorage = false): DownloadPolicy {
  if (plyrStorage) return 'open';
  if (access.closed) return picked === 'supporters' ? 'supporters' : 'off';
  return picked ?? 'open';
}

/** "where else you sell it": a link listeners can open; a sale there never opens the track here */
/** where else a track is sold: a link only. plyr.fm can't check a price there, so it asks for none. */
export interface SellDraft { url: string }

export function sellProblem(sell: SellDraft | undefined): string | undefined {
  if (!sell) return undefined;
  if (!normalizeLink(sell.url)) return 'use a full link, like https://you.bandcamp.com/track/name.';
  return undefined;
}

export function buyLinkFor(sell: SellDraft | undefined): BuyLink | undefined {
  if (!sell || sellProblem(sell)) return undefined;
  return { url: normalizeLink(sell.url)! };
}

/** a saved draft's sell row, or none */
export function readSellDraft(value: unknown): SellDraft | undefined {
  if (!value || typeof value !== 'object') return undefined;
  const { url } = value as Record<string, unknown>;
  return typeof url === 'string' ? { url } : undefined;
}

export function sellFromLink(link: BuyLink | undefined): SellDraft | undefined {
  return link ? { url: link.url } : undefined;
}

/** the rest of who gets the track: downloads, feeds, and where else it's sold */
export interface UploadOptions { downloads?: DownloadPolicy; listed: boolean; sell?: SellDraft }
export const DEFAULT_OPTIONS: UploadOptions = { listed: true };

export function readUploadOptions(value: unknown): UploadOptions {
  if (!value || typeof value !== 'object') return { ...DEFAULT_OPTIONS };
  const { downloads, listed, sell } = value as Record<string, unknown>;
  const picked = DOWNLOAD_CHOICES.find(choice => choice.value === downloads)?.value;
  // a saved choice that can't be read stays narrow: out of feeds, no downloads
  return { listed: listed === undefined || listed === true, ...(downloads === undefined ? {} : { downloads: picked ?? 'off' }), ...(readSellDraft(sell) ? { sell: readSellDraft(sell) } : {}) };
}

/** what an upload sends for these options; an only-you track has none of them */
export function optionsInput(options: UploadOptions, access: AccessDraft, plyrStorage: boolean, currency = UPLOAD_CURRENCY): { downloadPolicy?: DownloadPolicy; unlisted?: true; buyLink?: BuyLink } {
  if (onlyYou(access)) return {};
  const buyLink = buyLinkFor(options.sell);
  const downloadPolicy = options.downloads === undefined && !access.closed ? undefined : downloadsFor(access, options.downloads, plyrStorage);
  return { ...(downloadPolicy ? { downloadPolicy } : {}), ...(options.listed ? {} : { unlisted: true as const }), ...(buyLink ? { buyLink } : {}) };
}

export function optionsFromInput(input: { downloadPolicy?: DownloadPolicy; unlisted?: boolean; buyLink?: BuyLink }): UploadOptions {
  const sell = sellFromLink(input.buyLink);
  return { listed: !input.unlisted, ...(input.downloadPolicy ? { downloads: input.downloadPolicy } : {}), ...(sell ? { sell } : {}) };
}
