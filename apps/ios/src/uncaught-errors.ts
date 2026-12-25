import { AppState, Platform } from 'react-native';
import ExceptionsManager from 'react-native/Libraries/Core/ExceptionsManager';
import Constants from 'expo-constants';
import * as Updates from 'expo-updates';
import { playbackEvents } from '@plyr/next-core/playback-diagnostics';
import { describeCrash, endsApp, type ReportedException } from './crash-report';
import { saveCrash } from './saved-crashes';

const launchedAt = Date.now();
let keptRunning = false;
/** a timer that throws on every tick is one problem, saved once per launch */
const saved = new Set<string>();

function save(exception: ReportedException) {
  if (saved.has(exception.message)) return;
  saved.add(exception.message);
  const now = Date.now();
  saveCrash({
    ...describeCrash(exception, { events: playbackEvents(), now, uptimeMs: now - launchedAt, appState: AppState.currentState ?? 'unknown' }),
    platform: `${Platform.OS} ${Platform.Version}`,
    version: Constants.expoConfig?.version ?? 'unknown',
    build: Updates.updateId ?? 'embedded',
  });
}

if (!__DEV__) {
  // Errors from rendering reach React Native without passing the global handler, so saving happens here, where both arrive.
  // It also sees every console.error, which is not a crash.
  ExceptionsManager.unstable_setExceptionDecorator(exception => {
    if (exception.isFatal || keptRunning) save(exception);
    return exception;
  });
  const report = ErrorUtils.getGlobalHandler();
  ErrorUtils.setGlobalHandler((error, isFatal) => {
    const fatal = endsApp(isFatal, Date.now() - launchedAt);
    keptRunning = isFatal && !fatal;
    try { report(error, fatal); } finally { keptRunning = false; }
  });
}
