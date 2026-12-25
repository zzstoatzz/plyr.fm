import { playbackTrail, type DiagnosticEvent } from '@plyr/next-core/playback-diagnostics';

/** What React Native knows about an error on its way to the native side. */
export interface ReportedException {
  message: string;
  componentStack?: string | null;
  stack: readonly { methodName: string; lineNumber?: number | null; column?: number | null }[];
  isFatal: boolean;
}

/** expo-updates replaces a broken update only when its errors stay fatal, and watches for them until 10 seconds after the first screen. */
const STARTUP_MS = 20_000;

/** An error thrown by a timer or a listener leaves the screen and the audio intact, so once the app is up it needn't end it. */
export function endsApp(isFatal: boolean, uptimeMs: number): boolean {
  return isFatal && uptimeMs < STARTUP_MS;
}

/** Links can carry signatures, and records or accounts can be private. */
function withoutAddresses(text: string): string {
  return text.replace(/\b(?:at|https?|file|wss?):\/\/\S+/g, '[link]').replace(/\bdid:[a-z]+:\S+/g, '[account]');
}

/** One line on what went wrong, and a trail that starts with where in the code. */
export function describeCrash(exception: ReportedException, moment: { events: readonly DiagnosticEvent[]; now: number; uptimeMs: number; appState: string }) {
  const summary = withoutAddresses(exception.message.split('\n')[0]);
  const stack = exception.stack.slice(0, 10).map(frame => `${frame.methodName}@${frame.lineNumber ?? '?'}:${frame.column ?? '?'}`).join(' < ');
  const components = [...(exception.componentStack ?? '').matchAll(/^\s*(?:at|in) (\S+)/gm)].slice(0, 8).map(match => match[1]).join(' < ');
  const where = withoutAddresses([`stack ${stack}`, components && `in ${components}`].filter(Boolean).join(' | ')).slice(0, 900);
  return {
    error: `${exception.isFatal ? 'crashed' : 'kept running'} ${Math.round(moment.uptimeMs / 1000)}s after launch, ${moment.appState}: ${summary}`,
    trail: `${where} | ${playbackTrail(moment.events, moment.now, 1500 - where.length)}`,
  };
}
