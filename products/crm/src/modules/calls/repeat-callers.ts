import { and, desc, gte, lte, sql } from "drizzle-orm";
import { normalizePhone } from "@/common/normalize";
import type { DbOrTx } from "@/db/client";
import { calls as callsTable } from "@/db/schema";
import { notificationRule } from "@/modules/notifications/rules";

/**
 * Counted over calls, not contacts: the case that matters is a stranger who keeps trying.
 * `calls.external_number` holds whatever the provider sent, so SQL cannot group on it, and a normalised
 * column would go stale: `normalizePhone` depends on the instance's `PHONE_REGION`. So, as in
 * `calls/attribution.ts`, a digit-suffix prefilter in SQL and `normalizePhone` confirming in JS, over a
 * short window.
 */

/*
 * The missed-call rule's `windowDays` and `escalateAt` (`notification_rules`) say how far back attempts
 * count and at which one the task turns urgent.
 */

interface CallerAttempt {
  id: string;
  externalNumber: string | null;
  startedAt: Date;
  connected: boolean;
  direction: "inbound" | "outbound";
}

/**
 * Exact E.164 after normalisation. False when either side cannot be normalised: a withheld number is not
 * the same caller as another withheld one.
 */
export function sameCaller(a: string | null | undefined, b: string | null | undefined): boolean {
  const left = normalizePhone(a);
  const right = normalizePhone(b);
  return left !== null && left === right;
}

/** `history` is newest first. A connected call in either direction resets the count: somebody got through. */
function attemptsFrom(history: readonly CallerAttempt[]): CallerAttempt[] {
  const attempts: CallerAttempt[] = [];
  for (const call of history) {
    if (call.connected) break;
    if (call.direction === "inbound") attempts.push(call);
  }
  return attempts;
}

/**
 * Still outstanding, newest first, the call just logged included. The SQL narrows by the last 8 digits and
 * `sameCaller` confirms each exactly.
 */
export async function recentAttemptsFrom(
  tx: DbOrTx,
  externalNumber: string | null | undefined,
  now = new Date(),
): Promise<CallerAttempt[]> {
  const normalized = normalizePhone(externalNumber);
  if (!normalized) return []; // withheld or unparseable — there is nobody to count
  const sig = normalized.replace(/\D/g, "").slice(-8);
  if (sig.length < 6) return []; // too short to match safely, same bar as the relink

  const { windowDays = 7 } = await notificationRule(tx, "missed_call");
  const since = new Date(now.getTime() - windowDays * 24 * 60 * 60_000);
  // Bounded at both ends: a late delivery is processed with its own start time as `now`, and without the
  // upper bound a later connected call would make this caller read as zero attempts.
  const rows = await tx
    .select({
      id: callsTable.id,
      externalNumber: callsTable.externalNumber,
      startedAt: callsTable.startedAt,
      connected: callsTable.connected,
      direction: callsTable.direction,
    })
    .from(callsTable)
    .where(
      and(
        gte(callsTable.startedAt, since),
        lte(callsTable.startedAt, now),
        sql`regexp_replace(coalesce(${callsTable.externalNumber}, ''), '[^0-9]', '', 'g') LIKE ${"%" + sig}`,
      ),
    )
    .orderBy(desc(callsTable.startedAt))
    .limit(100);

  return attemptsFrom(rows.filter((row) => sameCaller(row.externalNumber, normalized)));
}
