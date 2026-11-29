/** The words of dialogs, drawers, confirmations, menus, hover cards and the
 * toaster: LocaleProvider's messages.overlays. A function receives what it must
 * place in the sentence, so a translation can reorder or pluralise it. */
export interface OverlaysMessages {
  /** A drawer's close button when the caller names none. */
  close: string;
  /** A confirmation's buttons and its busy line when the caller names none. */
  confirm: string;
  cancel: string;
  working: string;
  /** A context menu's accessible name when the caller names none. */
  actions: string;
  /** A hover card's accessible name when the caller names none. */
  recordPreview: string;
  /** The toast stack's landmark name and each toast's close button. */
  notifications: string;
  dismissNotification: string;
}

/** The English words, exactly as the library wrote them before they moved here. */
export const OVERLAYS_MESSAGES: OverlaysMessages = {
  close: 'Close',
  confirm: 'Confirm',
  cancel: 'Cancel',
  working: 'Working…',
  actions: 'Actions',
  recordPreview: 'Record preview',
  notifications: 'Notifications',
  dismissNotification: 'Dismiss notification',
};
