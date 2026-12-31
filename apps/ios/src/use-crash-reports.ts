import { useEffect } from 'react';
import { AppState } from 'react-native';
import { reportCrash } from './api-client';
import { sendKeptProblems } from './playback-problem-report';
import { forgetCrash, savedCrashes } from './saved-crashes';

let sending = false;

/** Whatever doesn't arrive stays saved for the next try. */
async function send() {
  if (sending) return;
  sending = true;
  try {
    for (const crash of savedCrashes()) {
      await reportCrash(crash);
      forgetCrash(crash);
    }
  } catch {
  } finally { sending = false; }
}

/** Sends saved crashes and failed plays at launch and whenever the app is left or reopened. */
export function useCrashReports() {
  useEffect(() => {
    void send(); sendKeptProblems();
    const change = AppState.addEventListener('change', () => { void send(); sendKeptProblems(); });
    return () => change.remove();
  }, []);
}
