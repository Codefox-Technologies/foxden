import { actionError, type ActionState } from "@codefox/shared/http/action.ts";

/**
 * One action over a list's picked rows (den canon v9, 7.5; H7): the single action, in turn, once a record. Each
 * record gets the single action's own access check, so a pick never reaches further than its rows would one by one;
 * a refusal is that record's alone and the rest still go. The list is deduplicated and capped, since it came from a
 * browser.
 */

/** The most records one bulk action takes: more than any list draws at once. */
export const BULK_MAX = 500;

export interface BulkOutcome {
  /** What the action was applied to, in the order asked. */
  done: string[];
  /** What it refused, with the refusal as thrown. */
  failed: Array<{ id: string; reason: unknown }>;
}

export async function eachOf(ids: readonly string[], act: (id: string) => Promise<unknown>): Promise<BulkOutcome> {
  const unique = [...new Set(ids.filter((id) => typeof id === "string" && id))];
  if (unique.length > BULK_MAX) throw new Error(`At most ${BULK_MAX} at once.`);
  const outcome: BulkOutcome = { done: [], failed: [] };
  for (const id of unique) {
    try {
      await act(id);
      outcome.done.push(id);
    } catch (reason) {
      outcome.failed.push({ id, reason });
    }
  }
  return outcome;
}

/** A bulk action's answer: what went (so Undo brings exactly those back), how many did not, and the first refusal in a person's words. */
export type BulkState = ActionState<{ done?: string[]; failed?: number }>;

/** The outcome as the bar reads it; the refusal goes through `actionError`, so a database's words never reach it. */
export function bulkState(outcome: BulkOutcome, fallback: string): BulkState {
  const [first] = outcome.failed;
  return { ok: outcome.done.length > 0, done: outcome.done, failed: outcome.failed.length, ...(first ? actionError(first.reason, fallback) : {}) };
}
