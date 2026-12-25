import { RepoResponseError } from './publishing/repo-rpc.ts';

/** An error whose message was written for the person using plyr.fm. Only these reach the screen word for word. */
export class PlainError extends Error {}

export const OFFLINE = "plyr.fm can't be reached. check your connection and try again.";
const offline = /failed to fetch|load failed|networkerror|network request failed|network connection was lost|^fetch failed: |internet connection appears to be offline/i;

/**
 * A request that got no answer at all. fetch throws a TypeError, or in the iPhone app an Error reading "fetch failed: "
 * and iOS's reason, which also covers a request the app itself cancelled; an OAuth session's fetch wraps that same
 * failure in a FetchRequestError (a numeric statusCode and the request, no `status`), so both count.
 */
export function noAnswer(failure: unknown): failure is Error {
  if (failure instanceof TypeError) return true;
  if (failure instanceof Error && failure.message.startsWith('fetch failed: ')) return !/abort|cancel/i.test(failure.message);
  return failure instanceof Error && 'request' in failure && typeof (failure as { statusCode?: unknown }).statusCode === 'number';
}

/** What a PDS error means for the person, by its status and error name. */
function hostMessage(failure: RepoResponseError): string {
  const name = failure.error;
  if (failure.status === 401 || name === 'ExpiredToken' || name === 'InvalidToken' || name === 'AuthRequired') return 'sign in again to keep going.';
  if (name === 'RecordNotFound') return 'this was deleted or moved. reload and try again.';
  if (name === 'InvalidSwap') return 'this changed somewhere else. reload and try again.';
  if (failure.status === 413 || name === 'BlobTooLarge' || name === 'PayloadTooLarge') return 'this file is too big for your PDS.';
  if (failure.status === 429 || name === 'RateLimitExceeded') return 'your PDS is busy. try again in a minute.';
  if (failure.status >= 500) return "your PDS couldn't finish that. try again in a moment.";
  return "your PDS didn't accept that. try again.";
}

/**
 * The words to show for a failure, or undefined when it carries none fit for a person:
 * a PlainError's message, plain copy for an account host's refusal, or the offline line.
 * Anything else (a developer message, a stack, a service's own text) is the caller's fallback.
 */
export function plainMessage(failure: unknown): string | undefined {
  if (failure instanceof PlainError) return failure.message;
  if (failure instanceof RepoResponseError) return hostMessage(failure);
  if (noAnswer(failure) && failure.message === 'network request timed out') return "your PDS isn't answering. try again in a moment.";
  if (noAnswer(failure) && offline.test(failure.message)) return OFFLINE;
  return undefined;
}

/** `plainMessage`, or `fallback` when the failure has nothing to say to a person. */
export function sayFailure(failure: unknown, fallback: string): string {
  return plainMessage(failure) ?? fallback;
}
