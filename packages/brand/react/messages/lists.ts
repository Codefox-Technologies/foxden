/** The words of record lists, editable lists and sortable lists:
 * LocaleProvider's messages.lists. A function receives what it must place in
 * the sentence, so a translation can reorder or pluralise it. */
export interface ListsMessages {
  /** ListEditor's add button. */
  addEntry: string;
  /** ListEditor's announcement after an entry is added, given its position from 1. */
  entryAdded: (position: number) => string;
  noEntries: string;
  /** One entry field's accessible name, given the list's label and the entry's position from 1. */
  entryLabel: (label: string, position: number) => string;
  /** An entry's remove button, given its position from 1 and its value (empty when blank). */
  removeEntry: (position: number, value: string) => string;
  /** ListEditor's announcement after an entry is removed, given its position from 1. */
  entryRemoved: (position: number) => string;
  /** SortableList's description of how to reorder. */
  reorderHint: string;
  /** A row's drag handle, given the row's label. */
  reorder: (label: string) => string;
  /** The announcement after a drag that ends where it began, given the row's label. */
  orderUnchanged: (label: string) => string;
  /** The announcement after a cancelled drag, given the row's label. */
  reorderCancelled: (label: string) => string;
  /** A row's move buttons, given the row's label. */
  moveUp: (label: string) => string;
  moveDown: (label: string) => string;
  /** The announcement after a move, given the row's label, its new position from 1 and the number of rows. */
  moved: (label: string, position: number, total: number) => string;
  /** Read before a ListItem's title, by a screen reader only, when it is done or needs attention. */
  done: string;
  needsAttention: string;
}

/** The English words, exactly as the library wrote them before they moved here. */
export const LISTS_MESSAGES: ListsMessages = {
  addEntry: 'Add entry',
  entryAdded: position => `Entry ${position} added.`,
  noEntries: 'No entries yet.',
  entryLabel: (label, position) => `${label}, entry ${position}`,
  removeEntry: (position, value) => `Remove entry ${position}${value ? `: ${value}` : ''}`,
  entryRemoved: position => `Entry ${position} removed.`,
  reorderHint: 'Drag a handle, press Alt with Up or Down, or use the move buttons to reorder. Escape cancels a drag.',
  reorder: label => `Reorder ${label}`,
  orderUnchanged: label => `${label}, order unchanged.`,
  reorderCancelled: label => `Reordering ${label} cancelled.`,
  moveUp: label => `Move ${label} up`,
  moveDown: label => `Move ${label} down`,
  moved: (label, position, total) => `${label}, position ${position} of ${total}.`,
  done: 'Done: ',
  needsAttention: 'Needs attention: ',
};
