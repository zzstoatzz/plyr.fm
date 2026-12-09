import { requireOptionalNativeModule } from 'expo';

interface SiriNative {
  /** the request Siri sent before anything here was listening, if it's still waiting */
  pending(): Promise<string | null>;
  /** tells Siri how the request went; a message is what Siri says instead of playing */
  finish(id: string, failure: string | null): Promise<void>;
  /** what Siri's search reads: where the catalog lives and whose results to leave out */
  configure(apiUrl: string, blocked: string[]): void;
  addListener(event: 'request', listener: (event: { request: string }) => void): { remove(): void };
}

/** null off iOS and in builds without the module */
export const siriNative = requireOptionalNativeModule<SiriNative>('PlyrSiri');
