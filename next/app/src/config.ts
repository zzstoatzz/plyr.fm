export { NSID, SITE_URL } from './auth-config';

// where links people share and scrobbles point. SITE_URL stays next.plyr.fm for sign-in
// until an installed build registers the fm.plyr scheme; its pages 301 to plyr.fm.
export const LINK_URL = 'https://plyr.fm';

export const API_URL = (process.env.EXPO_PUBLIC_API_URL || 'https://api.next.plyr.fm').replace(/\/$/, '');
