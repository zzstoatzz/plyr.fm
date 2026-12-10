/** where a new account can be made; the first is the one plyr.fm suggests */
export const ACCOUNT_HOSTS = [
  { name: 'selfhosted.social', url: 'https://selfhosted.social', description: 'free, community-run', info_url: 'https://selfhosted.social/info' },
] as const;

export type AccountHost = (typeof ACCOUNT_HOSTS)[number];

export const createAccountCopy = {
  label: 'where your account lives',
  hint: 'you can move it somewhere else later. Bluesky and Blacksky also make accounts, and they work here too.',
} as const;
