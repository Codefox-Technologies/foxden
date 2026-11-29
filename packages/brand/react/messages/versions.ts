/** The words of VersionDiff, the comparison of two versions: LocaleProvider's
 * messages.versions (VersionDiff renders on the server, so it takes them as
 * its words prop). A function receives what it must place in the sentence,
 * so a translation can reorder or pluralise it. */
export interface VersionsMessages {
  /** The earlier version's name; a beforeLabel prop replaces it. */
  before: string;
  /** The later version's name; an afterLabel prop replaces it. */
  after: string;
  /** The comparison's accessible name, given the two versions' names. */
  changesFrom: (before: string, after: string) => string;
  /** The summary line: each count as a number, for the plural, and as text in the locale's digits. */
  changes: (counts: {
    /** Words added. */
    added: { count: number; text: string };
    /** Words removed. */
    removed: { count: number; text: string };
    /** Paragraphs that changed. */
    paragraphs: { count: number; text: string };
  }) => string;
  /** The summary line when nothing changed. */
  noChanges: string;
  /** A folded run of unchanged paragraphs, given its length as a number and as text. */
  unchangedParagraphs: (count: number, text: string) => string;
  /** Read before an added paragraph, with its trailing space. */
  addedParagraph: string;
  /** Read before added words, with its trailing space. */
  addedWords: string;
  /** Read before a removed paragraph, with its trailing space. */
  removedParagraph: string;
  /** Read before removed words, with its trailing space. */
  removedWords: string;
  /** Read after an addition, with its leading space. */
  endOfAddition: string;
  /** Read after a removal, with its leading space. */
  endOfRemoval: string;
  /** The legend's added mark. */
  added: string;
  /** The legend's removed mark. */
  removed: string;
  /** Shown when both versions are empty. */
  bothEmpty: string;
}

const counted = (count: number, text: string, one: string, many: string) => `${text} ${count === 1 ? one : many}`;

/** The English words, exactly as the library wrote them before they moved here. */
export const VERSIONS_MESSAGES: VersionsMessages = {
  before: 'Before',
  after: 'After',
  changesFrom: (before, after) => `Changes from ${before} to ${after}`,
  changes: ({ added, removed, paragraphs }) => `${counted(added.count, added.text, 'word', 'words')} added, ${removed.text} removed, in ${counted(paragraphs.count, paragraphs.text, 'paragraph', 'paragraphs')}`,
  noChanges: 'No changes',
  unchangedParagraphs: (count, text) => counted(count, text, 'unchanged paragraph', 'unchanged paragraphs'),
  addedParagraph: 'Added paragraph: ',
  addedWords: 'Added: ',
  removedParagraph: 'Removed paragraph: ',
  removedWords: 'Removed: ',
  endOfAddition: ' (end of addition)',
  endOfRemoval: ' (end of removal)',
  added: 'Added',
  removed: 'Removed',
  bothEmpty: 'Both versions are empty.',
};
