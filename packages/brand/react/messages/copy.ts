/** The words of the copy button, copy field, secret reveal and code block:
 * LocaleProvider's messages.copy. A function receives what it must place in
 * the sentence, so a translation can reorder or pluralise it. */
export interface CopyMessages {
  /** The copy button's idle label when the caller names none, and its two outcomes. */
  copy: string;
  copied: string;
  copyFailed: string;
  /** The copy field's accessible name when the caller names none. */
  copyValue: string;
  /** The warning under a secret shown once. */
  storeSecret: string;
  /** A code block's title when the caller names none, and its source region, given that title. */
  code: string;
  source: (label: string) => string;
}

/** The English words, exactly as the library wrote them before they moved here. */
export const COPY_MESSAGES: CopyMessages = {
  copy: 'Copy',
  copied: 'Copied',
  copyFailed: 'Copy failed',
  copyValue: 'Copy value',
  // Existing output, kept byte-identical (it predates the house rule on dashes).
  storeSecret: 'Store it now — it is shown once and cannot be recovered.',
  code: 'Code',
  source: label => `${label} source`,
};
