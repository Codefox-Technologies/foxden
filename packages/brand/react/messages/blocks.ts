/** The words of a block canvas (BlockCanvas.tsx): LocaleProvider's messages.blocks. A product names each
 * block itself (`label`: "Heading", "Image"); these are the words around it. */
export interface BlocksMessages {
  /** Read once by a screen reader: how the canvas works from the keyboard. */
  canvasHint: string;
  /** The insert point between blocks, given the position a new block would take, from 1. */
  insertAt: (position: number) => string;
  /** The insert point's visible words when the canvas is empty. */
  insertFirst: string;
  /** A block's drag handle, given its label. */
  move: (label: string) => string;
  moveUp: (label: string) => string;
  moveDown: (label: string) => string;
  duplicate: (label: string) => string;
  remove: (label: string) => string;
  /** Announcements, each given the block's label (and where it now is, from 1). */
  moved: (label: string, position: number, total: number) => string;
  duplicated: (label: string) => string;
  removed: (label: string) => string;
  unchanged: (label: string) => string;
  cancelled: (label: string) => string;
  /** A drop target while a palette item is dragged over the canvas. */
  dropHere: string;
}

export const BLOCKS_MESSAGES: BlocksMessages = {
  canvasHint: 'Tab to a block and press Enter to edit it. Alt with the up and down arrows moves it, Delete removes it, and the arrows alone step from block to block.',
  insertAt: position => `Add a block at position ${position}`,
  insertFirst: 'Add the first block',
  move: label => `Move ${label}`,
  moveUp: label => `Move ${label} up`,
  moveDown: label => `Move ${label} down`,
  duplicate: label => `Duplicate ${label}`,
  remove: label => `Remove ${label}`,
  moved: (label, position, total) => `${label} moved to position ${position} of ${total}.`,
  duplicated: label => `${label} duplicated.`,
  removed: label => `${label} removed.`,
  unchanged: label => `${label} stayed where it was.`,
  cancelled: label => `Moving ${label} was cancelled.`,
  dropHere: 'Drop it here',
};
