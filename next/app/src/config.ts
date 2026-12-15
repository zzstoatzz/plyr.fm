export { NSID, SITE_URL } from './auth-config';

// where links people share and scrobbles point
export const LINK_URL = 'https://plyr.fm';

export const API_URL = (process.env.EXPO_PUBLIC_API_URL || 'https://api.next.plyr.fm').replace(/\/$/, '');
