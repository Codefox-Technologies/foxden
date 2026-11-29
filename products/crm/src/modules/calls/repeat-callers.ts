import { and, desc, gte, lte, sql } from "drizzle-orm";
import { normalizePhone } from "@/common/normalize";
import type { DbOrTx } from "@/db/client";
import { calls as callsTable } from "@/db/schema";
import { notificationRule } from "@/modules/notifications/rules";

/**
 * The repeat caller — the single most valuable fact a missed inbound call can
 * produce (play C1, I-5).
 *
 * One missed call from an unrecognised number is ambiguous: a supplier, a
 * recruiter, a wrong number. The SAME number three times in two days is a buyer,
 * and it is the case the play was ranked first for — the prospect in the
 * 11 September newsletter who rang back four times and left no row saying so.
 *
 * Counted over CALLS, not contacts, because that is exactly the case it exists
 * for: a stranger who keeps trying, whom we have no contact record for.
 *
 * ## Why there is no `normalized_external_number` column
 *
 * `calls.external_number` holds whatever the provider sent, so `+27 82 555 1234`
 * and `+27825551234` are two strings for one person and a naive SQL `GROUP BY`
 * counts them as two strangers — which would break this on precisely the case it
 * exists for. The obvious fix is a normalised column, indexed and backfilled.
 *
 * It is not the fix used here, for two reasons that only show up on contact with
 * the code:
 *
 *  - `normalizePhone` resolves a national-format number against the INSTANCE's
 *    configured `PHONE_REGION`. A migration is static SQL and cannot read it, so
 *    a SQL backfill would be wrong for exactly the rows it was added for, and a
 *    stored value would go stale the day an instance changed region.
 *  - The codebase already answers this question, in `calls/attribution.ts`: a
 *    digit-suffix prefilter in SQL, then `normalizePhone` confirming in JS. That
 *    is correct at every region setting and needs no migration.
 *
 * So this reuses that pattern, bounded much harder than the relink is — inbound,
 * unconnected, and inside a seven-day window — so the scan is over a handful of
 * rows rather than the whole dialer's history.
 */

/*
 * How far back two calls still count as the same person trying again, and at
 * which attempt the task stops being a note and starts being urgent, are the
 * missed-call rule's `windowDays` and `escalateAt` (`notification_rules`,
 * migration 0176; PROC-17): 7 and 2 out of the box, changed on the bell beside
 * Missed callers or with set_notification_rule.
 */

export interface CallerAttempt {
  id: string;
  externalNumber: string | null;
  startedAt: Date;
  connected: boolean;
  direction: "inbound" | "outbound";
}

/**
 * Do two raw provider numbers name the same phone? Exact E.164 after
 * normalisation — different country codes that share trailing digits never
 * collide, the same rule `callMatchesPhone` holds the relink to.
 *
 * Returns false when either side cannot be normalised at all: a withheld or
 * unparseable number is not "the same caller" as another withheld one.
 */
export function sameCaller(a: string | null | undefined, b: string | null | undefined): boolean {
  const left = normalizePhone(a);
  const right = normalizePhone(b);
  return left !== null && left === right;
}

/**
 * How many times this person has tried, given their calls newest-first.
 *
 * A connected call — in either direction — resets the count, because somebody
 * got through and the chasing is over. That is what stops a rescue task
 * outliving the conversation that answered it.
 *
 * Pure, so the rule is testable without a database and reusable by the weekly
 * "repeat callers per month" measure (I-8) as well as by the live path.
 */
export function attemptsFrom(history: readonly CallerAttempt[]): CallerAttempt[] {
  const attempts: CallerAttempt[] = [];
  for (const call of history) {
    if (call.connected) break; // somebody got through — everything older is settled
    if (call.direction === "inbound") attempts.push(call);
  }
  return attempts;
}

/**
 * Every inbound attempt from this number still outstanding, newest first — the
 * call just logged included.
 *
 * The SQL half narrows by the last 8 digits (the national subscriber part) so
 * the index on `started_at` carries the window and the regexp runs over a few
 * rows; `sameCaller` then confirms each one exactly.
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
  // Bounded at BOTH ends. A delivery that arrives late — a redrive, a retry, a
  // backfill — is processed with its own start time as `now`, and without the
  // upper bound it would read calls that happened AFTER it: if one of those
  // connected, `attemptsFrom` breaks on it immediately and the caller reads as
  // zero attempts, which renders a task body of "Attempts: ." for a call that
  // definitely happened.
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
