import { createHash } from "node:crypto";
import type { ActionItem, InvitedAttendee, MeetingSummary } from "./types";

/**
 * Action items keep their identity when Enhance runs again.
 *
 * An item's id was its position (`ai_0`, `ai_1`, ...), so a re-run handed the
 * same id to a different item: a tick, a removal or an agent's
 * `set_action_item_done` aimed at one item landed on whichever item now sat
 * in that slot, and every re-run reset the ticks. The id is now `ai_` plus a
 * sha256 prefix of the item's normalised text, so the same item gets the same
 * id from any run, and `mergeSummary` carries the ticks and the owner's
 * removals from the summary being replaced.
 *
 * Server only (node:crypto). The page never computes an id; it only sends
 * back ids it was given.
 */

/** What makes two items the same item: case, spacing and closing punctuation do not. */
export function normaliseActionText(text: string): string {
  return text
    .normalize("NFKC")
    .toLowerCase()
    .replace(/\s+/g, " ")
    .replace(/[\s.!?;:,]+$/, "")
    .trim();
}

/** `ai_` plus 12 hex characters of the sha256 of the normalised text. */
export function actionItemId(text: string): string {
  return `ai_${createHash("sha256").update(normaliseActionText(text)).digest("hex").slice(0, 12)}`;
}

/** An item as the recap model returns it, before it has an id. */
export interface DraftActionItem {
  text: string;
  owner?: string;
  ownerEmail?: string;
  due?: string;
  dueKind?: string;
}

/** A real calendar day as `YYYY-MM-DD`, or nothing: the model's date is checked, never trusted. */
export function validDueDay(value: unknown): string | undefined {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return undefined;
  const d = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === value ? value : undefined;
}

/**
 * Ids and open ticks for a fresh recap's items. Two items with the same
 * normalised text keep both, the second as `<id>_2` (the third `_3`), so a
 * repeated task with two owners stays two items. An `ownerEmail` survives only
 * when it is one of the meeting's invitees, and is stored as the calendar
 * spells it: the model is told to copy it from the invitee block, and an
 * address it made up, or one a participant planted in the transcript, never
 * becomes a person on the page. A `due` survives only as a real day, and its
 * kind is `on` unless the model said `before`.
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
 * The summary a re-run of Enhance writes: `next`'s content, with `prev`'s
 * ticks carried over and the items its owner removed kept out.
 *
 * A tick follows the item's id, and failing that its normalised text, which
 * is how a tick on a positional (`ai_0`) item from before ids were stable
 * reaches the same item's new id. An item whose text the owner removed
 * (`removedActionItemIds`) is dropped even when the model writes it again,
 * and the list is carried forward so it stays dropped.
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

/**
 * The tombstone a removal leaves: the removed item's text as an id, never the
 * text itself, so what the owner took out is not kept to keep it out.
 */
export function withRemovedActionItem(summary: MeetingSummary, item: ActionItem): MeetingSummary {
  const removed = new Set(summary.removedActionItemIds ?? []);
  removed.add(actionItemId(item.text));
  return { ...summary, removedActionItemIds: [...removed] };
}
