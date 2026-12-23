import { and, count, eq, inArray, isNull } from "drizzle-orm";
import { db } from "@/lib/db/client";
import { responses } from "@/lib/db/schema";
import type { FormDefinition } from "@codefoxai/pampas-core";

/** Never suspected spam: a flagged flood must not close the form to real people. */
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
