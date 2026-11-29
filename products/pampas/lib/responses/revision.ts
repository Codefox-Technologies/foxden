import { inArray, sql } from "drizzle-orm";
import type { DbOrTx } from "@/lib/db/client";
import { forms } from "@/lib/db/schema";

/**
 * Retires every cached AI artifact for these forms (spec §11: the cache keys on
 * a per-form responsesRevision "bumped on every submit, edit and delete, so no
 * stale artifact survives a change").
 *
 * Deliberately NOT called by draft create, draft autosave or draft expiry.
 * Those change only completion rate and drop-off, which Summary recomputes on
 * every request — and autosave is the product's hottest write, so bumping there
 * would serialise it behind this row lock for no benefit.
 *
 * Call it LAST in a transaction: it takes a forms row lock, and every extra
 * statement after it widens the window that submits contend over.
 */
export async function bumpResponsesRevision(tx: DbOrTx, formIds: string[]): Promise<void> {
  const unique = [...new Set(formIds)];
  if (unique.length === 0) return;
  await tx
    .update(forms)
    .set({ responsesRevision: sql`${forms.responsesRevision} + 1` })
    .where(inArray(forms.id, unique));
}
