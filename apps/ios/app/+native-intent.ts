/**
 * The iOS share extension opens `<scheme>://expo-sharing`; shared audio lands on upload.
 * `siri-check` is the debug build's stand-in for Siri, handled natively; it leaves the screen alone.
 * Android sends a finished sign-in back as a link. The sign-in that opened the browser is listening for it, so the
 * screen it started from stays; with the app closed in the meantime there is none, and the callback screen opens.
 */
export function redirectSystemPath({ path, initial }: { path: string; initial: boolean }) {
  if (/^([a-z0-9.+-]+:\/\/)?\/?siri-check\b/i.test(path)) return initial ? '/' : null;
  if (!initial && /^fm\.plyr:\/+oauth\/callback\b/i.test(path)) return null;
  return /^([a-z0-9.+-]+:\/\/)?\/?expo-sharing\b/i.test(path) ? '/upload' : path;
}
