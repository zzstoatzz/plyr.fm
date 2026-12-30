// @ts-nocheck: plain JS, bundled into the edge worker by scripts/build-edge.mjs
// What Apple reads from /.well-known/apple-app-site-association: the plyr.fm links an iPhone with the app opens in
// it. Only pages the app has, so a new page on the site stays in the browser until it's added here. Sign-in,
// settings and the rest never leave the browser. Phones keep a copy for about a week.
// The first match wins; `*` also matches slashes.
export const APP_LINKS = {
  applinks: {
    details: [{
      appIDs: ['65M396B5CL.fm.plyr'],
      components: [
        // the site moves these somewhere else; the app doesn't know them
        { '/': '/u/*/*', exclude: true },
        { '/': '/track/*/*', exclude: true },
        { '/': '/playlist/????????-????-????-????-????????????', exclude: true },
        // for making something, in the account signed in here
        { '/': '/playlist/new', exclude: true },
        { '/': '/icon-packs/edit', exclude: true },
        ...['/', '/track/?*', '/album/?*', '/playlist/?*', '/u/?*', '/jam/?*', '/radio', '/radio/?*', '/atlas', '/stats', '/icon-packs', '/icon-packs/?*'].map(path => ({ '/': path }))
      ]
    }]
  }
};
