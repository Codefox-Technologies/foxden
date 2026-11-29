/** The words of background work (BackgroundWork.tsx, background-work.ts):
 * LocaleProvider's messages.work. A product names each piece of work itself
 * (`label`, a noun phrase: "The Sales import"); these are the words around it. */
export interface WorkMessages {
  /** The panel's name. */
  title: string;
  /** Several pieces running at once, given the count raw (for a plural) and formatted. */
  running: (count: number, formatted: string) => string;
  /** Several pieces failed and not yet cleared. */
  failed: (count: number, formatted: string) => string;
  /** One piece failed, given its label. */
  oneFailed: (label: string) => string;
  /** One piece finished, given its label: the bell's sentence. */
  oneDone: (label: string) => string;
  /** How far one piece has got, given both numbers formatted. */
  progress: (done: string, total: string) => string;
  /** How far one piece has got when its total is not known yet. */
  soFar: (done: string) => string;
  /** The state words beside each piece in the panel. */
  stateRunning: string;
  stateDone: string;
  stateFailed: string;
  /** The panel's line when nothing is running and nothing is left to read. */
  empty: string;
  /** A finished piece's clear button, given its label. */
  dismiss: (label: string) => string;
  /** A failed piece's retry button. */
  retry: string;
  /** The link to where a piece's result is. */
  open: string;
}

export const WORK_MESSAGES: WorkMessages = {
  title: 'Background work',
  running: (count, formatted) => `${formatted} ${count === 1 ? 'task' : 'tasks'} running`,
  failed: (count, formatted) => `${formatted} ${count === 1 ? 'task' : 'tasks'} failed`,
  oneFailed: label => `${label} failed`,
  oneDone: label => `${label} finished`,
  progress: (done, total) => `${done} of ${total}`,
  soFar: done => `${done} so far`,
  stateRunning: 'Running',
  stateDone: 'Done',
  stateFailed: 'Failed',
  empty: 'Nothing is running.',
  dismiss: label => `Clear ${label}`,
  retry: 'Try again',
  open: 'Open',
};
