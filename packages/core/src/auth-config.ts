import { permissionSet } from './permission-sets.ts';

interface Options {
  siteUrl?: string;
  nsidPrefix?: string;
  audioSpaceType?: string;
  spaceManagingApp?: string;
  jamSpaceType?: string;
  playlistSpaceType?: string;
  jamStateCollection?: string;
  jamCoordinatorUrl?: string;
  jamServiceAudience?: string;
  jamJoinMethod?: string;
  uploadAuthorizeMethod?: string;
  uploadServiceAudience?: string;
  uploadCoordinatorUrl?: string;
  apiAudience?: string;
  moderationGroupHostDid?: string;
  requestSets?: boolean;
  /** sign in under plyr's services' api.plyr.fm names instead of their next.plyr.fm ones */
  movedAudiences?: boolean;
}

export function createAuthConfig(options: Options = {}) {
  const SITE_URL = (options.siteUrl || 'https://plyr.fm').replace(/\/$/, '');
  // atproto native clients redirect to the client_id host reversed:
  // next.plyr.fm → fm.plyr.next, plyr.fm → fm.plyr
  const NATIVE_REDIRECT_URI = `${new URL(SITE_URL).hostname.split('.').reverse().join('.')}:/oauth/callback`;
  const prefix = options.nsidPrefix || 'fm.plyr';

  const NSID = {
    track: `${prefix}.track`,
    list: `${prefix}.list`,
    like: `${prefix}.like`,
    comment: `${prefix}.comment`,
    profile: `${prefix}.actor.profile`,
    policy: `${prefix}.policy`,
    release: `${prefix}.release`,
    preferences: `${prefix}.preferences`
  } as const;

  const AUDIO_SPACE_TYPE = options.audioSpaceType || 'fm.plyr.next.audio';
  const SPACE_MANAGING_APP = options.spaceManagingApp || 'did:web:api.next.plyr.fm#plyr_space';
  const CLOSE_SCOPE = `space:${AUDIO_SPACE_TYPE}?authority=self&collection=${NSID.track}&action=read&action=create&action=delete&manage=create`;
  // a host may write `authority=self` back as the account's DID in the scope it grants
  function hasCloseGrant(scope: string, owner?: string): boolean {
    return scope.split(' ').some(value => {
      const [type, query] = value.split('?'), grant = new URLSearchParams(query), authority = grant.get('authority');
      return type === `space:${AUDIO_SPACE_TYPE}` && grant.getAll('authority').length === 1 && (authority === 'self' || authority === owner) && grant.getAll('collection').includes(NSID.track)
        && ['read', 'create', 'delete'].every(action => grant.getAll('action').includes(action)) && grant.getAll('manage').includes('create');
    });
  }
  // a host may write a repo grant as `repo:<nsid>` or `repo?collection=<nsid>`, and spell out the default actions
  function hasRepoGrant(scope: string, collection: string): boolean {
    return scope.split(' ').some(value => {
      const [type, query] = value.split('?'), grant = new URLSearchParams(query);
      const named = type === `repo:${collection}` || (type === 'repo' && grant.getAll('collection').includes(collection));
      const actions = grant.getAll('action');
      return named && (actions.length === 0 || ['create', 'update', 'delete'].every(action => actions.includes(action)));
    });
  }
  function hasPolicyGrant(scope: string): boolean {
    return hasRepoGrant(scope, NSID.policy);
  }
  function hasPreferencesGrant(scope: string): boolean {
    return hasRepoGrant(scope, NSID.preferences);
  }
  function hasCommentGrant(scope: string): boolean {
    return hasRepoGrant(scope, NSID.comment);
  }

  const PRIVATE_SPACE_TYPE = `${prefix}.privateMedia`;
  const PRIVATE_DELETE_SCOPE = `space:${PRIVATE_SPACE_TYPE}?authority=self&skey=self&collection=${NSID.track}&action=read&action=delete`;
  function isOwnedPrivateGrant(type: string, grant: URLSearchParams, owner?: string): boolean {
    const authority = grant.get('authority');
    return type === `space:${PRIVATE_SPACE_TYPE}` && grant.getAll('authority').length === 1
      && (authority === 'self' || authority === owner) && grant.get('skey') === 'self'
      && grant.getAll('collection').includes(NSID.track);
  }
  function hasPrivateDeleteGrant(scope: string, owner?: string): boolean {
    return scope.split(' ').some(value => {
      const [type, query] = value.split('?'), grant = new URLSearchParams(query);
      return isOwnedPrivateGrant(type, grant, owner) && grant.getAll('action').includes('read') && grant.getAll('action').includes('delete');
    });
  }

  const PRIVATE_PUBLISH_SCOPE = `space:${PRIVATE_SPACE_TYPE}?authority=self&skey=self&collection=${NSID.track}&action=read&action=create&manage=create`;
  // changing an only-you track's cover or title rewrites its record in place
  const PRIVATE_EDIT_SCOPE = `space:${PRIVATE_SPACE_TYPE}?authority=self&skey=self&collection=${NSID.track}&action=read&action=update`;
  function hasPrivateEditGrant(scope: string, owner?: string): boolean {
    return scope.split(' ').some(value => {
      const [type, query] = value.split('?'), grant = new URLSearchParams(query);
      return isOwnedPrivateGrant(type, grant, owner) && grant.getAll('action').includes('read') && grant.getAll('action').includes('update');
    });
  }
  function hasPrivatePublishGrant(scope: string, owner?: string): boolean {
    return scope.split(' ').some(value => {
      const [type, query] = value.split('?'), grant = new URLSearchParams(query);
      return isOwnedPrivateGrant(type, grant, owner) && grant.getAll('action').includes('read') && grant.getAll('action').includes('create') && grant.getAll('manage').includes('create');
    });
  }

  // an only-you playlist is its own space plyr.fm manages, admitting nobody but its owner
  const PLAYLIST_SPACE_TYPE = options.playlistSpaceType || 'fm.plyr.next.playlist';
  const PLAYLIST_SCOPE = `space:${PLAYLIST_SPACE_TYPE}?authority=self&collection=${NSID.list}&action=read&action=create&action=update&action=delete&manage=create&manage=delete`;
  function hasPlaylistGrant(scope: string, owner?: string): boolean {
    return scope.split(' ').some(value => {
      const [type, query] = value.split('?'), grant = new URLSearchParams(query), authority = grant.get('authority');
      return type === `space:${PLAYLIST_SPACE_TYPE}` && grant.getAll('authority').length === 1 && (authority === 'self' || authority === owner)
        && grant.getAll('collection').includes(NSID.list)
        && ['read', 'create', 'update', 'delete'].every(action => grant.getAll('action').includes(action))
        && ['create', 'delete'].every(manage => grant.getAll('manage').includes(manage));
    });
  }

  const JAM_SPACE = {
    type: options.jamSpaceType || 'fm.plyr.next.jam',
    collection: options.jamStateCollection || 'fm.plyr.next.jamState'
  } as const;

  const JAM_COORDINATOR_URL = (options.jamCoordinatorUrl || 'https://jams.next.plyr.fm').replace(/\/$/, '');
  // plyr's services moved from next.plyr.fm names to api.plyr.fm. Sessions granted under the old
  // names keep them until they sign in again, so the services answer to both, grant checks read
  // either, and a session signs service tokens under whichever name it holds (auth-state)
  const SERVICE_NAMES = {
    jams: { previous: 'did:web:jams.next.plyr.fm#jams', current: 'did:web:api.plyr.fm#plyr_jams' },
    appview: { previous: 'did:web:api.next.plyr.fm#plyr_appview', current: 'did:web:api.plyr.fm#plyr_appview' }
  } as const;
  const MOVED_AUDIENCES = options.movedAudiences ?? true;
  const nameFor = (service: keyof typeof SERVICE_NAMES) => MOVED_AUDIENCES ? SERVICE_NAMES[service].current : SERVICE_NAMES[service].previous;
  /** each service name and its other name */
  const AUDIENCE_ALIASES = new Map<string, string>(Object.values(SERVICE_NAMES).flatMap(({ previous, current }) => [[previous, current], [current, previous]] as const));
  const JAM_SERVICE_AUDIENCE = options.jamServiceAudience || nameFor('jams');
  /** `aud` is `audience` or its other name */
  const answersAs = (aud: string | null, audience: string) => aud === audience || (aud !== null && AUDIENCE_ALIASES.get(audience) === aud);
  const JAM_JOIN_METHOD = options.jamJoinMethod || `${JAM_SPACE.type}.join`;

  const UPLOAD_AUTHORIZE_METHOD = options.uploadAuthorizeMethod || `${prefix}.upload.authorize`;
  const UPLOAD_SERVICE_AUDIENCE = options.uploadServiceAudience || JAM_SERVICE_AUDIENCE;
  const UPLOAD_COORDINATOR_URL = (options.uploadCoordinatorUrl || JAM_COORDINATOR_URL).replace(/\/$/, '');
  const UPLOAD_SCOPE = `rpc:${UPLOAD_AUTHORIZE_METHOD}?aud=${UPLOAD_SERVICE_AUDIENCE}`;
  const DOWNLOAD_AUTHORIZE_METHOD = `${prefix}.download.authorize`;
  const DOWNLOAD_SCOPE = `rpc:${DOWNLOAD_AUTHORIZE_METHOD}?aud=${JAM_SERVICE_AUDIENCE}`;
  function hasDownloadGrant(scope: string): boolean {
    return scope.split(' ').some(value => {
      const [type, query] = value.split('?');
      const grant = new URLSearchParams(query);
      return type === `rpc:${DOWNLOAD_AUTHORIZE_METHOD}` && grant.getAll('aud').length === 1 && answersAs(grant.get('aud'), JAM_SERVICE_AUDIENCE);
    });
  }
  function hasUploadGrant(scope: string): boolean {
    return scope.split(' ').some(value => {
      const [type, query] = value.split('?');
      return type === `rpc:${UPLOAD_AUTHORIZE_METHOD}` && answersAs(new URLSearchParams(query).get('aud'), UPLOAD_SERVICE_AUDIENCE);
    });
  }

  // moderation answers at the appview; one grant per method, like the others
  const MODERATION_AUDIENCE = options.apiAudience || nameFor('appview');
  const MODERATION_METHODS = {
    createReport: `${prefix}.moderation.createReport`,
    getQueue: `${prefix}.moderation.getQueue`,
    getSubject: `${prefix}.moderation.getSubject`,
    emitEvent: `${prefix}.moderation.emitEvent`,
    createAgentKey: `${prefix}.moderation.createAgentKey`,
    listAgentKeys: `${prefix}.moderation.listAgentKeys`,
    revokeAgentKey: `${prefix}.moderation.revokeAgentKey`
  } as const;
  const moderationGrant = (method: string) => `rpc:${method}?aud=${MODERATION_AUDIENCE}`;
  const hasRpcGrant = (scope: string, method: string) => scope.split(' ').some(value => {
    const [type, query] = value.split('?');
    return type === `rpc:${method}` && answersAs(new URLSearchParams(query).get('aud'), MODERATION_AUDIENCE);
  });
  // every listener can report; the queue's grants are asked for only by
  // moderators, from the queue page, so a listener's consent screen stays short
  const REPORT_SCOPE = moderationGrant(MODERATION_METHODS.createReport);
  // agent keys ride along with the queue's grants; the queue itself needs only the first three
  const GRANULAR_MODERATOR_PARTS = [
    MODERATION_METHODS.getQueue, MODERATION_METHODS.getSubject, MODERATION_METHODS.emitEvent,
    MODERATION_METHODS.createAgentKey, MODERATION_METHODS.listAgentKeys, MODERATION_METHODS.revokeAgentKey
  ].map(moderationGrant);
  function hasReportGrant(scope: string): boolean { return hasRpcGrant(scope, MODERATION_METHODS.createReport); }
  function hasModeratorGrant(scope: string): boolean {
    return [MODERATION_METHODS.getQueue, MODERATION_METHODS.getSubject, MODERATION_METHODS.emitEvent].every(method => hasRpcGrant(scope, method));
  }
  // read-only and only ever your own; `aud=*` because the set's shared audience is the jams service, and a set can't name another
  const NOTIFICATION_METHODS = {
    list: `${prefix}.notification.listNotifications`,
    unread: `${prefix}.notification.getUnreadCount`,
    seen: `${prefix}.notification.updateSeen`
  } as const;
  const NOTIFICATION_SCOPES = Object.values(NOTIFICATION_METHODS).map(method => `rpc:${method}?aud=*`);
  function hasNotificationGrant(scope: string): boolean {
    return Object.values(NOTIFICATION_METHODS).every(method => scope.split(' ').some(value => {
      const [type, query] = value.split('?'), aud = new URLSearchParams(query).get('aud');
      return type === `rpc:${method}` && (aud === '*' || answersAs(aud, MODERATION_AUDIENCE));
    }));
  }
  const SYNC_SCOPE = `rpc:${JAM_JOIN_METHOD}?aud=${JAM_SERVICE_AUDIENCE}`;
  const JAM_SCOPE_PARTS = [
    `space:${JAM_SPACE.type}?authority=self&collection=${JAM_SPACE.collection}&action=create&action=update&manage=create&manage=update`,
    `space:${JAM_SPACE.type}?authority=*&collection=${JAM_SPACE.collection}&action=read`
  ];

  // any kind of record, but only in a jam's space: who's in, who added what, and whatever a jam keeps next
  const JAM_WRITE_SCOPE = `space:${JAM_SPACE.type}?authority=*&collection=*&action=create&action=update&action=delete`;
  function hasJamWriteGrant(scope: string): boolean {
    return scope.split(' ').some(value => {
      const [type, query] = value.split('?'), grant = new URLSearchParams(query);
      return type === `space:${JAM_SPACE.type}` && grant.get('authority') === '*' && grant.getAll('collection').includes('*')
        && ['create', 'update', 'delete'].every(action => grant.getAll('action').includes(action));
    });
  }

  // a jam that has ended takes its space with it; only the host's own session may delete one
  const JAM_END_SCOPE = `space:${JAM_SPACE.type}?authority=self&collection=${JAM_SPACE.collection}&action=delete&manage=delete`;
  function hasJamEndGrant(scope: string, owner?: string): boolean {
    return scope.split(' ').some(value => {
      const [type, query] = value.split('?'), grant = new URLSearchParams(query), authority = grant.get('authority');
      return type === `space:${JAM_SPACE.type}` && (authority === 'self' || authority === owner) && !grant.has('skey') && grant.getAll('manage').includes('delete');
    });
  }

  function hasSyncGrant(scope: string): boolean {
    return scope.split(' ').some(value => {
      const [type, query] = value.split('?');
      return type === `rpc:${JAM_JOIN_METHOD}` && answersAs(new URLSearchParams(query).get('aud'), JAM_SERVICE_AUDIENCE);
    });
  }

  function hasJamGrant(scope: string): boolean {
    return hasSyncGrant(scope) && scope.split(' ').some(value => {
      const [type, query] = value.split('?');
      const grant = new URLSearchParams(query);
      return type === `space:${JAM_SPACE.type}` && grant.get('authority') === '*' && grant.getAll('action').includes('read');
    });
  }

  const BASE_SCOPE_PARTS = ['atproto', ...Object.values(NSID).map(nsid => `repo:${nsid}`), 'blob:*/*'];
  const protectedAudioScope = prefix === 'fm.plyr'
    ? [`space:${prefix}.privateMedia?authority=*&collection=${NSID.track}&action=read`, `space:${AUDIO_SPACE_TYPE}?authority=*&collection=${NSID.track}&action=read`]
    : [];
  const SYNC_SCOPE_PARTS = [...BASE_SCOPE_PARTS, SYNC_SCOPE, UPLOAD_SCOPE, DOWNLOAD_SCOPE, REPORT_SCOPE];
  // what sign-in listed part by part before the sets; still registered, so older sessions keep upgrading
  const GRANULAR_SCOPE_PARTS = [...SYNC_SCOPE_PARTS, ...protectedAudioScope, ...JAM_SCOPE_PARTS, JAM_WRITE_SCOPE, JAM_END_SCOPE, PRIVATE_PUBLISH_SCOPE, PRIVATE_DELETE_SCOPE, PRIVATE_EDIT_SCOPE, CLOSE_SCOPE, PLAYLIST_SCOPE, ...NOTIFICATION_SCOPES];

  // createReport answers at the appview, not the jams service the set names, so it stays a part of its own
  const FULL_SET = permissionSet({
    id: `${prefix}.authFull`,
    title: 'plyr.fm',
    detail: 'upload and manage your tracks, albums and playlists, like and comment, join jams, and play what artists share with you',
    description: `Everything plyr.fm does as an account: write its records, publish and close tracks in the account's own audio spaces, keep only-you playlists, run jams, and read the spaces artists share with it. Request as include:${prefix}.authFull?aud=<the jams service>. Grows as plyr.fm does: a part added here reaches signed-in accounts as their hosts re-resolve the set.`,
    parts: GRANULAR_SCOPE_PARTS.filter(part => part !== 'atproto' && !part.startsWith('blob:') && part !== REPORT_SCOPE),
    // every part added after 2026-12-17's first publish goes here, or older sessions stop asking for the set
    added: [PRIVATE_EDIT_SCOPE, JAM_WRITE_SCOPE, JAM_END_SCOPE, ...NOTIFICATION_SCOPES]
  });
  const MODERATE_SET = permissionSet({
    id: `${prefix}.authModerate`,
    title: 'plyr.fm moderation',
    detail: 'review reports and act on them',
    description: `The review queue and its agent keys, for plyr.fm moderators. Request as include:${prefix}.authModerate?aud=<the appview>, added from the queue page.`,
    parts: GRANULAR_MODERATOR_PARTS
  });
  const PERMISSION_SETS = [FULL_SET, MODERATE_SET];
  // the same grants under each service's other name: registered beside these, so a host knows both
  // the deploy before sign-in switches names, and sessions holding the old ones can still upgrade
  const renamed = (part: string) => {
    const at = part.indexOf('?');
    if (at < 0) return part;
    const params = new URLSearchParams(part.slice(at + 1)), aud = params.get('aud'), other = aud && AUDIENCE_ALIASES.get(aud);
    if (!other) return part;
    return `${part.slice(0, at)}?aud=${part.startsWith('include:') ? encodeURIComponent(other) : other}`;
  };
  const ALIAS_SCOPE_PARTS = [...new Set([...GRANULAR_SCOPE_PARTS, ...GRANULAR_MODERATOR_PARTS, ...PERMISSION_SETS.map(set => set.include)].map(renamed))]
    .filter(part => !GRANULAR_SCOPE_PARTS.includes(part) && !GRANULAR_MODERATOR_PARTS.includes(part) && !PERMISSION_SETS.some(set => set.include === part));
  // registered (and published) one deploy before sign-in asks for them: a host caches client metadata for minutes
  const REQUEST_SETS = options.requestSets ?? true;
  const ACTIVE_SETS = REQUEST_SETS ? PERMISSION_SETS : [];
  const SCOPE_PARTS = REQUEST_SETS ? ['atproto', FULL_SET.include, 'blob:*/*', REPORT_SCOPE] : GRANULAR_SCOPE_PARTS;
  const groupAudience = options.moderationGroupHostDid;
  const groupMethod = 'org.atgrp.listJoinRequests';
  const MODERATION_GROUP = groupAudience ? {
    audience: groupAudience,
    method: groupMethod,
    scope: `rpc:${groupMethod}?aud=${groupAudience}`
  } : undefined;
  function hasGroupProofGrant(scope: string): boolean {
    return !!groupAudience && scope.split(' ').some(part => {
      const [type, query] = part.split('?');
      return type === `rpc:${groupMethod}` && new URLSearchParams(query).get('aud') === groupAudience;
    });
  }
  const MODERATOR_SCOPE_PARTS = REQUEST_SETS ? [MODERATE_SET.include] : GRANULAR_MODERATOR_PARTS;
  return {
    SITE_URL,
    NATIVE_REDIRECT_URI,
    NSID,
    AUDIO_SPACE_TYPE,
    SPACE_MANAGING_APP,
    CLOSE_SCOPE,
    hasCloseGrant,
    PLAYLIST_SPACE_TYPE,
    PLAYLIST_SCOPE,
    hasPlaylistGrant,
    hasPolicyGrant,
    hasCommentGrant,
    hasPreferencesGrant,
    PRIVATE_SPACE_TYPE,
    PRIVATE_DELETE_SCOPE,
    hasPrivateDeleteGrant,
    PRIVATE_PUBLISH_SCOPE,
    hasPrivatePublishGrant,
    PRIVATE_EDIT_SCOPE,
    hasPrivateEditGrant,
    JAM_SPACE,
    JAM_COORDINATOR_URL,
    JAM_SERVICE_AUDIENCE,
    JAM_JOIN_METHOD,
    UPLOAD_AUTHORIZE_METHOD,
    UPLOAD_SERVICE_AUDIENCE,
    UPLOAD_COORDINATOR_URL,
    UPLOAD_SCOPE,
    DOWNLOAD_AUTHORIZE_METHOD,
    DOWNLOAD_SCOPE,
    hasDownloadGrant,
    hasUploadGrant,
    SYNC_SCOPE,
    JAM_SCOPE_PARTS,
    hasJamEndGrant,
    hasSyncGrant,
    hasJamGrant,
    hasJamWriteGrant,
    BASE_SCOPE_PARTS,
    SYNC_SCOPE_PARTS,
    SCOPE_PARTS,
    GRANULAR_SCOPE_PARTS,
    GRANULAR_MODERATOR_PARTS,
    PERMISSION_SETS,
    ACTIVE_SETS,
    REQUEST_SETS,
    ALIAS_SCOPE_PARTS,
    AUDIENCE_ALIASES,
    MODERATION_AUDIENCE,
    NOTIFICATION_METHODS,
    hasNotificationGrant,
    MODERATION_METHODS,
    REPORT_SCOPE,
    MODERATOR_SCOPE_PARTS,
    MODERATION_GROUP,
    hasGroupProofGrant,
    hasReportGrant,
    hasModeratorGrant,
  };
}

export type AuthConfig = ReturnType<typeof createAuthConfig>;
