import { describePolicy, describeRule, type Policy, type Rule } from './policy.ts';

export type AccessRead =
  | { state: 'open' }
  | { state: 'owner-only' }
  | { state: 'closed'; space?: string; policies?: Policy[]; fallback?: Rule; error?: string };

/** one line on who can listen to a closed track, as now playing shows it on both apps; undefined for open tracks */
export function accessLine(access: AccessRead): string | undefined {
  if (access.state === 'open') return undefined;
  if (access.state === 'owner-only') return 'only you';
  const { policies, fallback, error, space } = access;
  const ways = policies?.length ? policies.map(describePolicy) : fallback ? [describeRule(fallback)] : [];
  if (!space || error) return 'closed';
  if (!policies) return 'closed · checking who can listen';
  return ways.length ? `open to ${ways.join(' · ')}` : 'closed · only the artist can listen';
}
