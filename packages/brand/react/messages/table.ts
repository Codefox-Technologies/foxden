/** The words of tables and bulk selection: LocaleProvider's messages.table. A
 * function receives what it must place in the sentence, so a translation can
 * reorder or pluralise it. */
export interface TableMessages {
  /** A table's scroll region when its caption is not text. */
  table: string;
  /** TableSkeleton's status when it is given none. */
  loadingRows: string;
  /** PickAll's name when it is given none. */
  selectAllRows: string;
  /** PickBox's name when it is given none, given the record's id. */
  selectRow: (id: string) => string;
  /** BulkBar's refusal when an action throws without a message. */
  actionFailed: string;
  /** BulkBar's spoken count, given how many rows are selected and how many could be. */
  selectionStatus: (count: number, total: number) => string;
  /** BulkBar's region name when it is given none. */
  bulkActions: string;
  /** BulkBar's visible count, given how many rows are selected. */
  selectedCount: (count: number) => string;
  /** Read after the visible count, by a screen reader only, given how many rows could be selected. */
  ofTotal: (total: number) => string;
  clearSelection: string;
}

/** The English words, exactly as the library wrote them before they moved here. */
export const TABLE_MESSAGES: TableMessages = {
  table: 'Table',
  loadingRows: 'Loading rows',
  selectAllRows: 'Select all rows',
  selectRow: id => `Select ${id}`,
  actionFailed: 'The action could not finish. Try again.',
  selectionStatus: (count, total) => `${count} selected of ${total}`,
  bulkActions: 'Bulk actions',
  selectedCount: count => `${count} selected`,
  ofTotal: total => ` of ${total}`,
  clearSelection: 'Clear selection',
};
