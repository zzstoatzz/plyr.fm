/** where a new account can be made; the first is the one plyr.fm suggests */
export const ACCOUNT_HOSTS = [
  { name: 'selfhosted.social', url: 'https://selfhosted.social', description: 'free, community-run', info_url: 'https://selfhosted.social/info' },
] as const;

export type AccountHost = (typeof ACCOUNT_HOSTS)[number];

export const createAccountCopy = {
  label: 'where your account lives',
  hint: 'you can move it somewhere else anytime',
} as const;

/** the sign-in card's words, the same on web and iOS */
export const signInCopy = {
  field: 'your handle',
  newHere: ['new to the atmosphere?', 'create an account'],
  haveOne: ['already have an account?', 'sign in'],
  password: 'plyr.fm never sees your password',
  comeBack: 'you’ll come right back here after',
} as const;
