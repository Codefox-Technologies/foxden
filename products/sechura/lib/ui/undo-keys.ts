import { inPopover, isTypingTarget, type KeyLike } from "@/packages/brand/react/keys";

/**
 * Ctrl/Cmd+Z undoes, Ctrl/Cmd+Shift+Z (and Ctrl+Y) redoes. It stands down in a text field, mid-IME, inside
 * a menu or listbox, and under a modal dialog, except the record drawer, which is a view of a record.
 */
export const RECORDS_CHANGED = "sechura:records-changed";
/** Exactly as Ctrl/Cmd+Z would. */
export const UNDO_REQUEST = "sechura:undo-request";
/**
 * It undoes the newest change, so a newer one takes its place and the next record write takes it away: an
 * older toast's Undo undid whatever had been done since.
 */
export const UNDO_TOAST = "undo";
export interface RecordsChangedDetail { recordIds: string[] }
export interface UndoRequestDetail { entryId?: number }

export function undoChord(e: KeyLike): "undo" | "redo" | null {
  if (!(e.metaKey || e.ctrlKey) || e.altKey || e.isComposing || e.defaultPrevented) return null;
  if (isTypingTarget(e.target) || inPopover(e.target)) return null;
  const key = e.key.toLowerCase();
  if (key === "z") return e.shiftKey ? "redo" : "undo";
  if (key === "y" && e.ctrlKey && !e.metaKey && !e.shiftKey) return "redo";
  return null;
}

/** Any modal but the record drawer. */
export function modalBlocksUndo(doc: Pick<Document, "querySelector"> | undefined = typeof document === "undefined" ? undefined : document): boolean {
  if (!doc) return false;
  return !!doc.querySelector('[role="dialog"][aria-modal="true"]:not(.fx-dialog-drawer), [role="alertdialog"][aria-modal="true"]');
}
