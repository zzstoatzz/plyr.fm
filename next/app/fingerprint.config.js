// package.json scripts here are dev tooling; the expo-audio patch applies through bun's patchedDependencies.
const { DEFAULT_SOURCE_SKIPS, SourceSkips } = require('expo/fingerprint');

module.exports = { sourceSkips: DEFAULT_SOURCE_SKIPS | SourceSkips.PackageJsonScriptsAll };
