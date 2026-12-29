// Android's own settings, only in an Android build: written in app.json, they change the iOS fingerprint, and iPhones
// stop getting over-the-air updates. Sign-in comes back to fm.plyr:/oauth/callback; iOS answers to its bundle id
// without being asked, Android only to the schemes it lists.
module.exports = ({ config }) => process.env.PLYR_ANDROID ? { ...config, android: { ...config.android, package: 'fm.plyr', scheme: 'fm.plyr' } } : config;
