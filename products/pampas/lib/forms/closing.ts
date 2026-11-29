import { and, count, eq, inArray, isNull } from "drizzle-orm";
import { db } from "@/lib/db/client";
import { responses } from "@/lib/db/schema";
import type { FormDefinition } from "@codefoxai/pampas-core";

/**
 * Countable responses for closing.responseLimit: submitted or edited, never drafts, never test, never one flagged as
 * suspected spam (a flagged flood must not close the form to real people), never one deleted.
 */
export async function submittedResponseCount(formId: string): Promise<number> {
  const [row] = await db.select({ n: count() }).from(responses)
    .where(and(
      eq(responses.formId, formId),
      inArray(responses.status, ["submitted", "edited"]),
      eq(responses.testMode, false),
      eq(responses.suspectedSpam, false),
      isNull(responses.deletedAt),
    ));
  return row?.n ?? 0;
}

/**
 * Whether the form takes responses. `versionWithdrawn` is the live version's `withdrawnAt`: a withdrawn version is
 * no longer offered, so while it is the live one the form is closed (before this, the page kept showing it and
 * every save and submit failed with version_withdrawn).
 */
export function closedState(
  status: string, def: FormDefinition, submittedCount: number, now = new Date(), versionWithdrawn: Date | null = null,
): { closed: boolean; closedMessage?: string } {
  const c = def.settings.closing;
  const closed = status === "closed"
    || versionWithdrawn !== null
    || (!!c.closeAt && new Date(c.closeAt) <= now)
    || (c.responseLimit != null && submittedCount >= c.responseLimit);
  return { closed, closedMessage: c.closedMessage };
}
