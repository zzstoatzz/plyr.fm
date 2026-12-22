// package.json scripts here are dev tooling; the expo-audio patch applies through bun's patchedDependencies.
const { DEFAULT_SOURCE_SKIPS, SourceSkips } = require('expo/fingerprint');

// patches/ is hashed: any edit to patches/README.md stops over-the-air updates until the next native build. Fold it
// into ../../packages/patches/README.md when one ships.
module.exports = { sourceSkips: DEFAULT_SOURCE_SKIPS | SourceSkips.PackageJsonScriptsAll };
