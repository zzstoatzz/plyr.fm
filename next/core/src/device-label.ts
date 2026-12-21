/** A short name for this device in the "play on" list, such as "Mac · Chrome" or "iPhone". At most 40 bytes, like the coordinator allows. */
export function deviceLabel(ua: string): string {
  const system = /iPhone/.test(ua) ? 'iPhone' : /iPad/.test(ua) || /Macintosh/.test(ua) && /Mobile\//.test(ua) ? 'iPad'
    : /Android/.test(ua) ? 'Android' : /Macintosh|Mac OS X/.test(ua) ? 'Mac' : /Windows/.test(ua) ? 'Windows'
    : /CrOS/.test(ua) ? 'Chromebook' : /Linux/.test(ua) ? 'Linux' : '';
  const browser = /Edg\//.test(ua) ? 'Edge' : /OPR\//.test(ua) ? 'Opera' : /Firefox\/|FxiOS/.test(ua) ? 'Firefox'
    : /Chrome\/|CriOS/.test(ua) ? 'Chrome' : /Safari\//.test(ua) ? 'Safari' : '';
  return [system, browser].filter(Boolean).join(' · ') || 'browser';
}

/** What the player calls a device: its label, or a plain stand-in for one from before labels. */
export function deviceName(label: string | undefined): string {
  return label || 'another device';
}

export function isHandheld(label: string | undefined): boolean {
  return /^(iPhone|iPad|Android)/.test(label ?? '');
}
