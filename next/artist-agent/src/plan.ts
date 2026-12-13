import type { Track } from '../../core/src/api.ts';
import { trackAudience, audienceTitle, type Audience } from '../../core/src/access/audience.ts';
import { describeRule, formatPrice, type Policy, type Rule } from '../../core/src/access/policy.ts';
import { formatProvider, type StoreProduct } from '../../core/src/access/providers.ts';
import { productsFor, singleInstead, singleInsteadLine } from '../../core/src/access/stores.ts';
import { rulesPlan } from '../../core/src/access/move.ts';

// the pure part of the artist helper: reading what the agent typed, finding
// tracks and products, and saying what a change would do before it happens.

export class UsageError extends Error {}

export interface Flags { [name: string]: string[] }

/** `who-can-listen x people --bought a --bought b --signed-in` → positionals + repeatable flags */
export function parseArgs(argv: string[]): { positional: string[]; flags: Flags } {
  const positional: string[] = [];
  const flags: Flags = {};
  for (let index = 0; index < argv.length; index++) {
    const value = argv[index];
    if (!value.startsWith('--')) { positional.push(value); continue; }
    const [name, inline] = value.slice(2).split(/=(.*)/s, 2);
    const next = argv[index + 1];
    const takes = VALUE_FLAGS.has(name);
    const flagValue = inline ?? (takes && next !== undefined && !next.startsWith('--') ? (index++, next) : '');
    if (takes && !flagValue) throw new UsageError(`--${name} needs a value.`);
    (flags[name] ??= []).push(flagValue);
  }
  return { positional, flags };
}

const VALUE_FLAGS = new Set(['bought', 'people', 'shop', 'store', 'api', 'port']);

/** a track the artist named by its id, its at:// address, or its exact title */
export function findTrack(tracks: Track[], text: string): Track {
  const wanted = text.trim();
  const byId = tracks.find(track => track.record.rkey === wanted || track.record.uri === wanted || track.id === wanted);
  if (byId) return byId;
  const titled = tracks.filter(track => track.metadata.title.trim().toLowerCase() === wanted.toLowerCase());
  if (titled.length === 1) return titled[0];
  if (titled.length > 1) throw new UsageError(`${titled.length} tracks are called "${wanted}". use the id instead: ${titled.map(track => track.record.rkey).join(', ')}`);
  throw new UsageError(`no track called "${wanted}". run \`status\` to see your tracks and their ids.`);
}

/** something the artist's stores sell (an album, or a track sold there), named by its address or its exact title */
export function findProduct(products: StoreProduct[], text: string): StoreProduct {
  const wanted = text.trim();
  const exact = products.find(product => product.good === wanted);
  if (exact) return exact;
  let titled = products.filter(product => product.title.toLowerCase() === wanted.toLowerCase());
  // a one-track release sells a bundle and its single under one title: the single covers both
  const single = titled.find(product => product.kind === 'single' && titled.every(other => other === product || other.kind === 'bundle' && product.partOf?.includes(other.title)));
  if (single) titled = [single];
  if (titled.length === 1) return titled[0];
  if (titled.length > 1) throw new UsageError(`more than one thing in your stores is called "${wanted}". use its address from \`products\`.`);
  throw new UsageError(`nothing called "${wanted}" in your connected stores, neither a release nor a track sold there. run \`products\` to see what they sell, with each one's exact title.`);
}

/** the track's own single in the artist's stores: the same title, sold alone or inside a release */
export function trackSingle(products: StoreProduct[], title: string): StoreProduct {
  const own = productsFor(products, title).filter(product => product.kind === 'single');
  if (own.length === 1) return own[0];
  if (own.length > 1) throw new UsageError(`more than one track in your stores is called "${title}". use --bought with its address from \`products\`.`);
  throw new UsageError(`no track called "${title}" in your connected stores. use --bought with a release or track from \`products\`.`);
}

export interface Target { audience: Exclude<Audience, 'only-you'>; rules: Rule[] }

/** what the agent asked for, as an audience and the ways in */
export function readTarget(positional: string[], flags: Flags, products: StoreProduct[], members: string[], title = ''): Target {
  const choice = positional[0];
  if (choice === 'everyone') {
    if (flags.bought || flags['bought-track'] || flags.supporters || flags['signed-in'] || flags.people) throw new UsageError('everyone can already play it: drop the --bought / --supporters / --signed-in / --people options.');
    return { audience: 'everyone', rules: [] };
  }
  if (choice === 'only-you') throw new UsageError('moving a track to only you is done on plyr.fm itself, not here.');
  if (choice !== 'people') throw new UsageError('say who can listen: `everyone`, or `people` with at least one of --bought, --supporters, --signed-in, --people.');
  const rules: Rule[] = [];
  const bought = (flags.bought ?? []).map(text => findProduct(products, text));
  if (flags['bought-track']) bought.unshift(trackSingle(products, title));
  for (const product of bought) {
    if (rules.some(rule => rule.kind === 'receipt' && rule.good === product.good)) continue;
    rules.push({ kind: 'receipt', format: product.format, issuer: product.issuer, good: product.good });
  }
  if (flags.supporters) rules.push({ kind: 'supporter' });
  if (flags['signed-in']) rules.push({ kind: 'signedIn' });
  if (members.length) rules.push({ kind: 'members', members });
  if (!rules.length) throw new UsageError('`people` needs at least one way in: --bought-track, --bought <release or track>, --supporters, --signed-in, or --people <handles>.');
  return { audience: 'supporters', rules };
}

/** "people who bought RX TAPES on bazaar ($5)" */
export function ruleLine(rule: Rule, products: StoreProduct[], price: (amount: number, currency: string) => string = formatPrice): string {
  if (rule.kind !== 'receipt') return rule.kind === 'members' ? `people you name (${rule.members.length})` : describeRule(rule);
  const product = products.find(item => item.good === rule.good);
  const cost = product?.price ? ` (${price(product.price.amount, product.price.currency)})` : '';
  const also = product?.kind === 'single' && product.partOf?.length ? `, ${product.soldAlone ? 'alone or ' : ''}with ${product.partOf.map(title => `"${title}"`).join(' or ')}` : '';
  return `people who bought ${product ? `"${product.title}"` : rule.good} on ${formatProvider(rule.format)?.name ?? 'another store'}${cost}${also}`;
}

function audienceLine(audience: Audience, rules: Rule[], products: StoreProduct[]): string {
  if (audience !== 'supporters') return audienceTitle(audience);
  return `${audienceTitle(audience)}: ${rules.map(rule => ruleLine(rule, products)).join('; ') || 'nobody yet'}`;
}

/** the dry run: what changes for this track, in words the artist can check */
export function describeChange(track: Track, policies: Policy[], target: Target, products: StoreProduct[]): { lines: string[]; changes: boolean } {
  const from = trackAudience(track);
  const current = from === 'supporters' ? policies.map(policy => policy.rule) : [];
  const lines = [`"${track.metadata.title}" (${track.record.rkey})`, `  now:   ${audienceLine(from, current, products)}`];
  if (from === 'only-you') return { lines: [...lines, '  only you tracks are changed on plyr.fm itself.'], changes: false };
  const plan = target.audience === 'supporters' && from === 'supporters' ? rulesPlan(policies, target.rules) : undefined;
  const same = from === target.audience && (!plan || (!plan.add.length && !plan.remove.length));
  lines.push(`  after: ${audienceLine(target.audience, target.rules, products)}`);
  if (same) return { lines: [...lines, '  nothing to change.'], changes: false };
  if (from === 'everyone' && target.audience === 'supporters') lines.push('  the audio moves into a permissioned space on your PDS. the track stays listed; only the people above can play it.');
  if (from === 'supporters' && target.audience === 'everyone') lines.push('  the audio moves back onto the public track. anyone can play it.');
  if (target.rules.some(rule => rule.kind === 'members')) lines.push('  note: the list of people you name is public.');
  if (plan?.remove.some(policy => policy.rule.kind === 'receipt' && policy.rule.legacy)) lines.push('  note: your store rule is saved in an older form; this saves it again in the current one.');
  const chosen = target.rules.flatMap(rule => rule.kind === 'receipt' ? products.filter(product => product.good === rule.good) : []);
  const instead = singleInstead(products, chosen, track.metadata.title);
  if (instead) lines.push(`  heads up: ${singleInsteadLine(instead, formatPrice)} (use --bought-track)`);
  return { lines, changes: true };
}
