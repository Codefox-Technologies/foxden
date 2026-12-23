/** The words of toastError's humanised reasons: LocaleProvider's
 * messages.errors. A server's own message passes through untouched; these
 * stand in for a bare HTTP reason phrase, a status code or nothing at all.
 * toastError is not a component, so a product passes them in:
 * `toastError(title, error, { words: useLocale().messages.errors })`. */
export interface ErrorsMessages {
  /** No response came back: the network or the server is out of reach. */
  offline: string;
  /** Status 400 or 422. */
  requestNotRight: string;
  /** Status 401. */
  sessionEnded: string;
  /** Status 403. */
  noAccess: string;
  /** Status 404. */
  gone: string;
  /** Status 408. */
  tooSlow: string;
  /** Status 409. */
  conflict: string;
  /** Status 413. */
  fileTooLarge: string;
  /** Status 415. */
  fileTypeUnsupported: string;
  /** Status 429. */
  tooManyRequests: string;
  /** Any status from 500 up. */
  serverProblem: string;
  /** Any other status. */
  didNotWork: string;
  /** No status and no message. */
  somethingWrong: string;
  /** The page was left open across a deploy and called a server action the new build no longer has. */
  outdated: string;
  /** The button beside `outdated`. */
  reload: string;
}

/** The English words, exactly as the library wrote them before they moved here. */
export const ERRORS_MESSAGES: ErrorsMessages = {
  offline: 'Could not reach the server. Check your connection and try again.',
  requestNotRight: 'Something in that request was not right.',
  sessionEnded: 'Your session has ended. Sign in again to continue.',
  noAccess: 'You do not have access to that.',
  // A colon, not the long dash it had before the house rule on dashes.
  gone: 'That is no longer here: it may have been moved or deleted.',
  tooSlow: 'That took too long. Try again.',
  conflict: 'Someone changed this while you had it open. Reload and try again.',
  fileTooLarge: 'That file is too large.',
  fileTypeUnsupported: 'That file type is not supported.',
  tooManyRequests: 'Too many requests in a row. Give it a moment.',
  serverProblem: 'The server had a problem handling that. Try again in a moment.',
  didNotWork: 'That did not work.',
  somethingWrong: 'Something went wrong.',
  outdated: 'This page is out of date after an update. Reload it and try again.',
  reload: 'Reload',
};
