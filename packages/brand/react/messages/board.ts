/** The words of Board and its announcements: LocaleProvider's
 * messages.board. A function receives what it must place in the sentence, so
 * a translation can reorder or pluralise it. */
export interface BoardMessages {
  /** A board with no columns; an empty prop replaces it. */
  noColumns: string;
  loadingColumns: string;
  loadingRecords: string;
  /** A column with no records; a column's empty prop replaces it. */
  noRecords: string;
  /** A card's Move menu, given the card's title. */
  move: (title: string) => string;
  moveUp: string;
  moveDown: string;
  moveToTop: string;
  moveToBottom: string;
  /** How to move a card, read with every Move button. */
  moveHint: string;
  /** The column tabs of a narrow board, given the board's name. */
  columnTabs: (label: string) => string;
  /** A column's list of cards, given its title. */
  records: (title: string) => string;
  /** A column's count against its limit, as read aloud, and whether it is over. */
  countOfLimitSaid: (count: number, limit: number, over: boolean) => string;
  /** A column's count against its limit, as shown. */
  countOfLimit: (count: number, limit: number) => string;
  /** The foot of a column loaded in part, given how many of its records it does not hold. */
  notShown: (count: number) => string;
  /** The collapse button of an open column, given its title. */
  collapse: (title: string) => string;
  /** The expand button of a collapsed column, given its title. */
  expand: (title: string) => string;
  /** A column's progress meter, given its title. */
  progress: (title: string) => string;
  /** What an urgent card's glyph says to a screen reader. */
  urgent: string;
  /** After a move: the card's title, its column, and where it now stands. */
  moved: (title: string, column: string, position: number, of: number) => string;
  /** A move that cannot happen because the card is already first in its column. */
  alreadyFirst: (title: string, column: string) => string;
  /** A move that cannot happen because the card is already last in its column. */
  alreadyLast: (title: string, column: string) => string;
  /** A move that cannot happen because the card is already in the first column. */
  alreadyFirstColumn: (title: string, column: string) => string;
  /** A move that cannot happen because the card is already in the last column. */
  alreadyLastColumn: (title: string, column: string) => string;
  /** A move that cannot happen because the card or the column it would go to is locked. */
  cannotMove: (title: string) => string;
}

/** The English words, exactly as the library wrote them before they moved here. */
export const BOARD_MESSAGES: BoardMessages = {
  noColumns: 'No columns to show.',
  loadingColumns: 'Loading columns…',
  loadingRecords: 'Loading records…',
  noRecords: 'No records here.',
  move: title => `Move ${title}`,
  moveUp: 'Move up',
  moveDown: 'Move down',
  moveToTop: 'Move to top',
  moveToBottom: 'Move to bottom',
  moveHint: 'Drag a card, use its Move menu, or press Alt with arrow keys. Up and Down reorder; Left and Right change columns.',
  columnTabs: label => `${label} columns`,
  records: title => `${title} records`,
  countOfLimitSaid: (count, limit, over) => `${count} of ${limit}${over ? ', over limit' : ''}`,
  countOfLimit: (count, limit) => `${count} of ${limit}`,
  notShown: count => `${count} not shown`,
  collapse: title => `Collapse ${title}`,
  expand: title => `Expand ${title}`,
  progress: title => `${title} progress`,
  urgent: 'Needs action now',
  moved: (title, column, position, of) => `${title} moved to ${column}, position ${position} of ${of}.`,
  alreadyFirst: (title, column) => `${title} is already first in ${column}.`,
  alreadyLast: (title, column) => `${title} is already last in ${column}.`,
  alreadyFirstColumn: (title, column) => `${title} is already in the first column, ${column}.`,
  alreadyLastColumn: (title, column) => `${title} is already in the last column, ${column}.`,
  cannotMove: title => `${title} cannot move there.`,
};
