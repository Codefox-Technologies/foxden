import { and, desc, eq, gte, lt, sql as dsql } from "drizzle-orm";
import type { DbOrTx } from "@/db/client";
import { deals, tasks } from "@/db/schema";
import { isTestDeal } from "@/modules/test-records/service";

/**
 * Play 18, W-8: days from signature to kickoff, in its two halves.
 *
 * - **Signature → confirmation** is our clicking: from Corsac's completion time
 *   (`deals.sow_signed_at`) to the win (`deals.won_at`).
 * - **Confirmation → kickoff** is delivery's scheduling: from the win to the
 *   kickoff task being marked done.
 *
 * They have different owners and different fixes, and one total would hide
 * which of them is slow. A deal won before its SOW came back signed counts as
 * zero days for the first half — nobody waited on the signature — rather than
 * a negative that drags the median. Only deals won inside the window, and only
 * the latest win of each (`won_at` is re-stamped on a re-win).
 */

const DAY_MS = 24 * 60 * 60 * 1000;
const ROW_LIMIT = 200;

export interface Half {
  /** Deals this half could be measured for. */
  deals: number;
  medianDays: number | null;
}

export interface SignatureToKickoff {
  /** The window's length in days: `days` as asked, or the span of `from`/`to`. */
  days: number;
  /** Deals won in the window. */
  won: number;
  /** Of those, how many had a signed SOW on file. */
  withSignature: number;
  signatureToConfirmation: Half;
  confirmationToKickoff: Half;
  /** Won deals whose kickoff task exists and is not done yet. */
  kickoffWaiting: number;
  /** Won deals with no kickoff task at all — raised before rung 4, or the rule is off. */
  noKickoff: number;
  rows: Array<{
    dealId: string;
    title: string;
    sowSignedAt: Date | null;
    wonAt: Date;
    kickoffDoneAt: Date | null;
    signatureToConfirmationDays: number | null;
    confirmationToKickoffDays: number | null;
  }>;
  /** True when more deals were won in the window than `rows` lists; the counts still cover all of them. */
  truncated: boolean;
}

function median(values: number[]): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  const m = sorted.length % 2 ? sorted[mid]! : (sorted[mid - 1]! + sorted[mid]!) / 2;
  return Math.round(m * 10) / 10;
}

const days = (from: Date, to: Date) => Math.max(0, (to.getTime() - from.getTime()) / DAY_MS);

export async function signatureToKickoff(
  db: DbOrTx,
  /** `days` back from now, or a [from, to) window (Reports' dates), which wins. */
  opts: { days?: number; from?: Date; to?: Date; now?: Date } = {},
): Promise<SignatureToKickoff> {
  const now = opts.now ?? new Date();
  const until = opts.to ?? now;
  const since = opts.from ?? new Date(until.getTime() - Math.min(Math.max(opts.days ?? 90, 1), 365) * DAY_MS);
  const window = Math.round((until.getTime() - since.getTime()) / DAY_MS);
  const rows = await db
    .select({
      dealId: deals.id,
      title: deals.title,
      sowSignedAt: deals.sowSignedAt,
      wonAt: deals.wonAt,
      kickoffDoneAt: tasks.completedAt,
      kickoffId: tasks.id,
    })
    .from(deals)
    .leftJoin(tasks, and(eq(tasks.dealId, deals.id), dsql`${tasks.slaKind} = 'kickoff'`))
    .where(
      and(
        eq(deals.status, "won"),
        gte(deals.wonAt, since),
        lt(deals.wonAt, until),
        // A test deal's win is no win to measure (Bastian's PRD, section 5 rule 7).
        dsql`NOT ${isTestDeal(deals.id)}`,
      ),
    )
    .orderBy(desc(deals.wonAt));

  const measured = rows.map((r) => ({
    dealId: r.dealId,
    title: r.title,
    sowSignedAt: r.sowSignedAt,
    wonAt: r.wonAt!,
    kickoffDoneAt: r.kickoffDoneAt && r.kickoffDoneAt <= now ? r.kickoffDoneAt : null,
    kickoffExists: Boolean(r.kickoffId),
  }));
  const first = measured.filter((r) => r.sowSignedAt).map((r) => days(r.sowSignedAt!, r.wonAt));
  const second = measured.filter((r) => r.kickoffDoneAt).map((r) => days(r.wonAt, r.kickoffDoneAt!));

  return {
    days: window,
    won: measured.length,
    withSignature: first.length,
    signatureToConfirmation: { deals: first.length, medianDays: median(first) },
    confirmationToKickoff: { deals: second.length, medianDays: median(second) },
    kickoffWaiting: measured.filter((r) => r.kickoffExists && !r.kickoffDoneAt).length,
    noKickoff: measured.filter((r) => !r.kickoffExists).length,
    rows: measured.slice(0, ROW_LIMIT).map((r) => ({
      dealId: r.dealId,
      title: r.title,
      sowSignedAt: r.sowSignedAt,
      wonAt: r.wonAt,
      kickoffDoneAt: r.kickoffDoneAt,
      signatureToConfirmationDays: r.sowSignedAt ? Math.round(days(r.sowSignedAt, r.wonAt) * 10) / 10 : null,
      confirmationToKickoffDays: r.kickoffDoneAt ? Math.round(days(r.wonAt, r.kickoffDoneAt) * 10) / 10 : null,
    })),
    truncated: measured.length > ROW_LIMIT,
  };
}
