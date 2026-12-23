import type { User } from "@/lib/auth/session";
import type { DbOrTx } from "@/lib/db/client";
import { mailRidersChanged } from "@/lib/results-reports/reports";
import { ridersChanged as sharesRidersChanged } from "@/lib/results-share/shares";

/**
 * A saved report or board changed: every shared link and Results mail that carries it goes back to a person. Loaded
 * only on a change, since the links' and mails' files import the reports' own. `by` is null for the system (an erase
 * with no person behind it).
 */
export async function ridersChanged(tx: DbOrTx, by: Pick<User, "id"> | null, ids: readonly string[], now = new Date()): Promise<void> {
  await sharesRidersChanged(tx, by, ids, now);
  await mailRidersChanged(tx, by, ids, now);
}
