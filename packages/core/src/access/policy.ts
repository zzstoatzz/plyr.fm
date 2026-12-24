import type { Track } from '../api.ts';
import { formatProvider, receiptProvider } from './providers.ts';

// mirrors services/api/src/internal/space/policy.zig: strict parse, unknown
// rules ignored, passing any one policy opens every space it names.

export type Rule =
  | { kind: 'signedIn' }
  | { kind: 'members'; members: string[] }
  | { kind: 'supporter'; brokers?: string[] }
  | { kind: 'purchase'; amount: number; currency: string; brokers?: string[] }
  /**
   * a receipt of `format`, signed by `issuer`, that bought `good` or included it;
   * see providers.ts. `legacy` marks a rule read from the shape written before
   * 2026-12-10 ({provider, storefront, product}), so the next save rewrites it.
   */
  | { kind: 'receipt'; format: string; issuer: string; good: string; legacy?: true };

/** `spaces` are the spaces this policy opens; `subject` is the release or track it sells or grants, when named */
export interface Policy { uri: string; cid: string; rkey: string; spaces: string[]; rule: Rule; title?: string; subject?: string }

const MAX_SPACES = 16;

const DID = /^did:[a-z]+:[a-zA-Z0-9._:%-]+$/;
const NSID = /^[a-zA-Z]([a-zA-Z0-9-]*[a-zA-Z0-9])?(\.[a-zA-Z0-9]([a-zA-Z0-9-]*[a-zA-Z0-9])?)+\.[a-zA-Z][a-zA-Z0-9]{0,62}$/;
const RECORD_URI = /^at:\/\/did:[a-z]+:[a-zA-Z0-9._:%-]+\/[a-zA-Z0-9.-]+\/[a-zA-Z0-9._:~-]+$/;
const object = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value);
const dids = (value: unknown, min: number, max: number) => Array.isArray(value) && value.length >= min && value.length <= max
  && value.every(item => typeof item === 'string' && DID.test(item)) ? value as string[] : undefined;

export function spaceParts(uri: string): { authority: string; type: string; skey: string } | undefined {
  const match = /^at:\/\/(did:[^/]+)\/space\/([^/]+)\/([^/]+)$/.exec(uri);
  return match ? { authority: match[1], type: match[2], skey: match[3] } : undefined;
}

/** the space a track's audio is closed in, if it is one policies can open */
export function trackSpace(track: Track, audioSpaceType: string): string | undefined {
  const space = track.access.space_uri;
  const parts = space ? spaceParts(space) : undefined;
  return parts && parts.type === audioSpaceType && parts.authority === track.artist.did ? space! : undefined;
}

export function isOpen(track: Track): boolean {
  return !track.access.space_uri && !track.access.gate && (track.access.visibility === 'public' || track.access.visibility === 'unlisted');
}

/** the first track of an album whose every track is closed: its rules are the album's. undefined when any of it plays for everyone */
export function closedRelease(tracks: Track[], audioSpaceType: string): Track | undefined {
  return tracks.length && tracks.every(track => trackSpace(track, audioSpaceType)) ? tracks[0] : undefined;
}

/** spaces named by their legacy gate keep working until the artist writes a policy */
export function implicitRule(space: string): Rule | undefined {
  const skey = spaceParts(space)?.skey;
  return skey === 'supporters' ? { kind: 'supporter' } : skey === 'signed-in' ? { kind: 'signedIn' } : undefined;
}

/**
 * a rule's `$type`. receipts are experimental, so they are their own type in the
 * namespace's `unspecced` group (`fm.plyr.policy` -> `fm.plyr.unspecced.receipt`),
 * free to change or go away, instead of a def of the policy lexicon.
 */
export function ruleType(policyCollection: string, kind: Rule['kind']): string {
  return kind === 'receipt' ? `${policyCollection.replace(/\.policy$/, '')}.unspecced.receipt` : `${policyCollection}#${kind}`;
}

function rule(value: unknown, policyCollection: string): Rule | undefined {
  if (!object(value) || typeof value.$type !== 'string') return undefined;
  const local = value.$type.startsWith(`${policyCollection}#`) ? value.$type.slice(policyCollection.length + 1) : '';
  const kind = value.$type === ruleType(policyCollection, 'receipt') ? 'receipt' : local === 'receipt' ? '' : local;
  const brokers = value.brokers === undefined ? undefined : dids(value.brokers, 1, 16);
  if (value.brokers !== undefined && !brokers) return undefined;
  if (kind === 'signedIn') return { kind };
  if (kind === 'members') { const members = dids(value.members, 0, 512); return members && { kind, members }; }
  if (kind === 'supporter') return { kind, ...(brokers ? { brokers } : {}) };
  if (kind === 'purchase' && Number.isSafeInteger(value.amount) && (value.amount as number) >= 1
    && typeof value.currency === 'string' && /^[A-Z]{3}$/.test(value.currency)) {
    return { kind, amount: value.amount as number, currency: value.currency, ...(brokers ? { brokers } : {}) };
  }
  if (kind === 'receipt') return receipt(value);
  return undefined;
}

function receipt(value: Record<string, unknown>): Rule | undefined {
  const issuer = value.format === undefined ? value.storefront : value.issuer;
  const good = value.format === undefined ? value.product : value.good;
  if (typeof issuer !== 'string' || !DID.test(issuer) || typeof good !== 'string' || !RECORD_URI.test(good)) return undefined;
  if (typeof value.format === 'string') return NSID.test(value.format) ? { kind: 'receipt', format: value.format, issuer, good } : undefined;
  // the shape written before 2026-12-10: the store's id where the format goes
  const format = typeof value.provider === 'string' ? receiptProvider(value.provider)?.format : undefined;
  return format ? { kind: 'receipt', format, issuer, good, legacy: true } : undefined;
}

/** a Rule as the client stores it ({ kind, ... }), checked as strictly as a record's rule */
export function readRule(value: unknown): Rule | undefined {
  if (!object(value) || typeof value.kind !== 'string') return undefined;
  const { kind, ...fields } = value;
  return rule({ ...fields, $type: ruleType('rule.policy', kind as Rule['kind']) }, 'rule.policy');
}

/** whether two rules let in the same people, so a retried write can skip one that exists */
export function sameRule(a: Rule, b: Rule): boolean {
  const key = (value: Rule) => JSON.stringify(value.kind === 'members' ? { ...value, members: [...value.members].sort() } : value, Object.keys(value).sort());
  return a.kind === b.kind && key(a) === key(b);
}

/** one listRecords item from `author`'s repo, or undefined when it opens nothing */
export function parsePolicy(item: unknown, author: string, { audioSpaceType, policyCollection }: { audioSpaceType: string; policyCollection: string }): Policy | undefined {
  if (!object(item) || typeof item.uri !== 'string' || typeof item.cid !== 'string' || !object(item.value)) return undefined;
  const prefix = `at://${author}/${policyCollection}/`;
  if (!item.uri.startsWith(prefix) || item.value.$type !== policyCollection) return undefined;
  const spaces = spaceList(item.value);
  if (!spaces?.every(space => { const parts = spaceParts(space); return parts?.authority === author && parts.type === audioSpaceType; })) return undefined;
  const parsed = rule(item.value.rule, policyCollection);
  if (!parsed) return undefined;
  const title = typeof item.value.title === 'string' && item.value.title.trim() ? item.value.title.trim() : undefined;
  const subject = typeof item.value.subject === 'string' && item.value.subject.startsWith(`at://${author}/`) ? item.value.subject : undefined;
  return { uri: item.uri, cid: item.cid, rkey: item.uri.slice(prefix.length), spaces, rule: parsed, ...(title ? { title } : {}), ...(subject ? { subject } : {}) };
}

/** `spaces`, or the single `space` older records carry; never both */
function spaceList(value: Record<string, unknown>): string[] | undefined {
  if (value.space !== undefined && value.spaces !== undefined) return undefined;
  if (typeof value.space === 'string') return [value.space];
  const list = value.spaces;
  return Array.isArray(list) && list.length >= 1 && list.length <= MAX_SPACES && list.every(entry => typeof entry === 'string') ? list as string[] : undefined;
}

export function policyRecord(policyCollection: string, spaces: string[], value: Rule, title?: string, subject?: string) {
  const { kind, ...fields } = value;
  // a legacy rule is only ever rewritten in the current shape
  delete (fields as { legacy?: true }).legacy;
  return {
    $type: policyCollection, spaces, rule: { $type: ruleType(policyCollection, kind), ...fields },
    ...(title?.trim() ? { title: title.trim() } : {}), ...(subject ? { subject } : {}), createdAt: new Date().toISOString(),
  };
}

export function formatPrice(amount: number, currency: string): string {
  try {
    const format = new Intl.NumberFormat(undefined, { style: 'currency', currency });
    return format.format(amount / 10 ** (format.resolvedOptions().maximumFractionDigits ?? 2));
  } catch { return `${amount} ${currency}`; }
}

/** an amount as text parsePrice reads back: "1500", "7.50", no grouping or symbol */
export function priceText(amount: number, currency: string): string {
  let digits = 2;
  try { digits = new Intl.NumberFormat(undefined, { style: 'currency', currency }).resolvedOptions().maximumFractionDigits ?? 2; } catch { return String(amount); }
  return (amount / 10 ** digits).toFixed(digits).replace(/\.0+$/, '');
}

/** major-unit text ("5", "4.99") to the currency's smallest unit, or undefined */
export function parsePrice(text: string, currency: string): number | undefined {
  let digits = 2;
  try { digits = new Intl.NumberFormat(undefined, { style: 'currency', currency }).resolvedOptions().maximumFractionDigits ?? 2; } catch { return undefined; }
  const match = /^\s*(\d{1,7})(?:[.,](\d+))?\s*$/.exec(text);
  if (!match || (match[2]?.length ?? 0) > digits) return undefined;
  const amount = Number(match[1]) * 10 ** digits + Number((match[2] ?? '').padEnd(digits, '0') || 0);
  return amount >= 1 ? amount : undefined;
}

export function describeRule(value: Rule): string {
  switch (value.kind) {
    case 'signedIn': return 'anyone signed in';
    case 'members': return value.members.length === 1 ? '1 listed person' : `${value.members.length} listed people`;
    case 'supporter': return 'supporters';
    case 'purchase': return `people who paid ${formatPrice(value.amount, value.currency)} or more`;
    case 'receipt': return `people who bought it on ${formatProvider(value.format)?.name ?? 'another store'}`;
  }
}

export function describePolicy(policy: Pick<Policy, 'rule' | 'title'>): string {
  return policy.title ?? describeRule(policy.rule);
}
