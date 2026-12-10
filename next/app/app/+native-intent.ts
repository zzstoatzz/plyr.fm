/**
 * The iOS share extension opens `<scheme>://expo-sharing`; shared audio lands on upload.
 * `siri-check` is the debug build's stand-in for Siri, handled natively; it leaves the screen alone.
 */
export function redirectSystemPath({ path, initial }: { path: string; initial: boolean }) {
  if (/^([a-z0-9.+-]+:\/\/)?\/?siri-check\b/i.test(path)) return initial ? '/' : null;
  return /^([a-z0-9.+-]+:\/\/)?\/?expo-sharing\b/i.test(path) ? '/upload' : path;
}
