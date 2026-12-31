import { createAuthConfig } from '@plyr/next-core/auth-config';

export const moderationGroupUrl: string | undefined = import.meta.env.PUBLIC_MODERATION_GROUP_URL;
const groupHostDid: string | undefined = import.meta.env.PUBLIC_MODERATION_GROUP_HOST_DID;
if (!!moderationGroupUrl !== !!groupHostDid) throw new Error('set both the moderation group URL and host DID');
if (groupHostDid && !/^did:[a-z]+:[a-zA-Z0-9._:%-]+$/.test(groupHostDid)) throw new Error('invalid moderation group host DID');
if (moderationGroupUrl) {
  const url = new URL(moderationGroupUrl);
  if ((url.protocol !== 'https:' && url.origin !== `http://127.0.0.1:${url.port}`) || !/^\/g\/[a-z0-9.-]+\/?$/i.test(url.pathname)) {
    throw new Error('expected the moderation group page URL');
  }
}

export const authOptions = {
  moderationGroupHostDid: groupHostDid,
  siteUrl: import.meta.env.PUBLIC_SITE_URL,
  nsidPrefix: import.meta.env.PUBLIC_NSID_PREFIX,
  audioSpaceType: import.meta.env.PUBLIC_AUDIO_SPACE_TYPE,
  spaceManagingApp: import.meta.env.PUBLIC_SPACE_MANAGING_APP,
  jamSpaceType: import.meta.env.PUBLIC_JAM_SPACE_TYPE,
  playlistSpaceType: import.meta.env.PUBLIC_PLAYLIST_SPACE_TYPE,
  jamStateCollection: import.meta.env.PUBLIC_JAM_STATE_COLLECTION,
  jamCoordinatorUrl: import.meta.env.PUBLIC_JAM_COORDINATOR_URL,
  jamServiceAudience: import.meta.env.PUBLIC_JAM_SERVICE_AUDIENCE,
  jamJoinMethod: import.meta.env.PUBLIC_JAM_JOIN_METHOD,
  uploadAuthorizeMethod: import.meta.env.PUBLIC_UPLOAD_AUTHORIZE_METHOD,
  uploadServiceAudience: import.meta.env.PUBLIC_UPLOAD_SERVICE_AUDIENCE,
  uploadCoordinatorUrl: import.meta.env.PUBLIC_UPLOAD_COORDINATOR_URL,
};

export const authConfig = createAuthConfig(authOptions);

/** next.plyr.fm, which installed iOS builds signed in through before plyr.fm took over */
export const OLD_SITE_URL = 'https://next.plyr.fm';
