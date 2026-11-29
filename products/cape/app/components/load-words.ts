/**
 * Why a screen's read failed, in its own words. A mistyped call address said
 * "Check your connection and retry". Those words are for a read that never reached Cape (`status` null); an answer Cape
 * gave says what it was. A screen names its own 403 and 404 before it asks here.
 */
export function loadFailedWords(what: string, status: number | null): string {
  return status === null ? `Could not load ${what}. Check your connection and retry.`
    : status === 401 ? "Your session expired. Sign in again."
    : `Cape couldn’t load ${what} just now. Try again in a moment.`;
}
