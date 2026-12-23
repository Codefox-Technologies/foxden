import { createHash } from "node:crypto";
import type { ActionItem, InvitedAttendee, MeetingSummary } from "./types";

/**
 * An id comes from the item's text, not its position, so ticks and removals stay on the right item when
 * Enhance runs again. Server only: the page never computes an id.
 */

/** Case, spacing and closing punctuation do not make a different item. */
function normaliseActionText(text: string): string {
  return text
    .normalize("NFKC")
    .toLowerCase()
    .replace(/\s+/g, " ")
    .replace(/[\s.!?;:,]+$/, "")
    .trim();
}

export function actionItemId(text: string): string {
  return `ai_${createHash("sha256").update(normaliseActionText(text)).digest("hex").slice(0, 12)}`;
}

export interface DraftActionItem {
  text: string;
  owner?: string;
  ownerEmail?: string;
  due?: string;
  dueKind?: string;
}

/** A real calendar day as `YYYY-MM-DD`, or nothing: the model's date is checked, never trusted. */
function validDueDay(value: unknown): string | undefined {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return undefined;
  const d = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === value ? value : undefined;
}

/**
 * A repeated text keeps both items, the second as `<id>_2`. `ownerEmail` survives only when it is one of the
 * meeting's invitees: the model can make an address up, or copy one a participant planted in the transcript.
 */
export function assignActionItemIds(
  items: readonly DraftActionItem[],
  attendees?: readonly InvitedAttendee[],
): ActionItem[] {
  const invitees = new Map((attendees ?? []).map((a) => [a.email.trim().toLowerCase(), a.email]));
  const seen = new Map<string, number>();
  return items
    .filter((a) => typeof a?.text === "string" && a.text.trim())
    .map((a): ActionItem => {
      const base = actionItemId(a.text);
      const n = (seen.get(base) ?? 0) + 1;
      seen.set(base, n);
      const ownerEmail =
        typeof a.ownerEmail === "string" ? invitees.get(a.ownerEmail.trim().toLowerCase()) : undefined;
      const due = validDueDay(a.due);
      return {
        id: n === 1 ? base : `${base}_${n}`,
        text: a.text,
        owner: a.owner,
        ...(ownerEmail ? { ownerEmail } : {}),
        ...(due ? { due, dueKind: a.dueKind === "before" ? "before" : "on" } : {}),
        done: false,
      };
    });
}

/**
 * Carries over `prev`'s ticks and keeps out what its owner removed, even when the model writes it again. A
 * tick follows the id, or failing that the text, because old items have positional ids (`ai_0`).
 */
export function mergeSummary(
  prev: MeetingSummary | null | undefined,
  next: MeetingSummary,
): MeetingSummary {
  const removed = new Set(prev?.removedActionItemIds ?? []);
  const doneById = new Map<string, boolean>();
  const doneByText = new Map<string, boolean>();
  for (const a of prev?.actionItems ?? []) {
    doneById.set(a.id, a.done);
    const key = normaliseActionText(a.text);
    if (!doneByText.has(key)) doneByText.set(key, a.done);
  }
  const actionItems = next.actionItems
    .filter((a) => !removed.has(actionItemId(a.text)))
    .map((a) => {
      const done = doneById.get(a.id) ?? doneByText.get(normaliseActionText(a.text));
      return done === undefined ? a : { ...a, done };
    });
  return { ...next, actionItems, ...(removed.size ? { removedActionItemIds: [...removed] } : {}) };
}

/** Stores the removed item's id, never its text. */
export function withRemovedActionItem(summary: MeetingSummary, item: ActionItem): MeetingSummary {
  const removed = new Set(summary.removedActionItemIds ?? []);
  removed.add(actionItemId(item.text));
  return { ...summary, removedActionItemIds: [...removed] };
}
