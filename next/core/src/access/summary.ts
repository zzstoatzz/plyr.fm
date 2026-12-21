import { describePolicy, describeRule, type Policy, type Rule } from './policy.ts';

export type AccessRead =
  | { state: 'open' }
  | { state: 'owner-only' }
  | { state: 'closed'; space?: string; policies?: Policy[]; fallback?: Rule; error?: string };

/** "a, b or c" */
function either(items: string[]): string {
  return items.length < 2 ? items.join('') : `${items.slice(0, -1).join(', ')} or ${items.at(-1)}`;
}

/**
 * one line on who can listen to a closed track, as now playing shows it on both apps. only the artist sees it: a
 * listener who is in is already listening, and one who isn't gets the ways in instead. undefined for open tracks.
 */
export function accessLine(access: AccessRead, mine: boolean): string | undefined {
  if (!mine || access.state === 'open') return undefined;
  if (access.state === 'owner-only') return 'only you can listen';
  const { policies, fallback, error, space } = access;
  const ways = policies?.length ? policies.map(describePolicy) : fallback ? [describeRule(fallback)] : [];
  if (!space || error) return 'closed';
  if (!policies) return 'checking who can listen…';
  return ways.length ? `${either(ways)} can listen` : 'only you can listen';
}
