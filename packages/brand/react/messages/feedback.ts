/** The words of notices, the now rule, marks, the machine line, stat tiles,
 * skeletons, spinners and progress: LocaleProvider's messages.feedback. A
 * function receives what it must place in the sentence, so a translation can
 * reorder or pluralise it. */
export interface FeedbackMessages {
  /** The dismiss control on an Alert or a Banner. */
  dismiss: string;
  /** Progress whose amount of work is not known yet. */
  inProgress: string;
  /** Progress with no known total, given the amount done, already formatted. */
  soFar: (amount: string) => string;
  /** A meter's spoken value, given its value, its maximum and, when it has one, its zone's word. */
  meterValue: (value: number, max: number, zone?: string) => string;
  /** A meter's zones, spoken after its value. */
  zones: Record<'calm' | 'attention' | 'urgent', string>;
  /** RouteError's retry button. */
  tryAgain: string;
  /** Before RouteError's support digest. */
  supportReference: string;
  /** NavProgress's accessible name. */
  loadingPage: string;
  /** What Loading and Spinner announce. */
  loading: string;
  /** Spoken after a danger StatTile's figure, since its glyph is hidden. */
  statDanger: string;
  /** Spoken after a warning StatTile's figure. */
  statWarning: string;
  /** Spoken after a toned figure's name (FIGURE_TONE_WORDS). */
  figureTones: Record<'attention' | 'urgent' | 'past', string>;
  /** MachineLine's attribution when the caller names nobody. */
  machineGenerated: string;
  /** FirstThing with nothing left to do, and the line under it. */
  nothingNeedsYou: string;
  nothingNeedsYouHint: string;
  /** FirstThing's way back from the last thing done. */
  undo: string;
  /** Opens and folds a long text. */
  readAll: string;
  showLess: string;
  /** The main action was pressed before one of the pictures was chosen. */
  chooseFirst: string;
}

export const FEEDBACK_MESSAGES: FeedbackMessages = {
  dismiss: 'Dismiss',
  inProgress: 'In progress',
  soFar: amount => `${amount} so far`,
  meterValue: (value, max, zone) => `${value} of ${max}${zone ? `, ${zone}` : ''}`,
  zones: { calm: 'calm', attention: 'attention', urgent: 'urgent' },
  tryAgain: 'Try again',
  supportReference: 'Support reference',
  loadingPage: 'Loading page',
  loading: 'Loading',
  statDanger: 'Error',
  statWarning: 'Needs attention',
  figureTones: { attention: 'Needs doing', urgent: 'Needs action now', past: 'Failed' },
  machineGenerated: 'Machine generated',
  nothingNeedsYou: 'Nothing needs you',
  nothingNeedsYouHint: 'When something does, it shows here first.',
  undo: 'Undo',
  readAll: 'Read all of it',
  showLess: 'Show less',
  chooseFirst: 'Choose one first.',
};
