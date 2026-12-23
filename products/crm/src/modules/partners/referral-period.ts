import type { Role } from "@codefox/shared/access";
import { eq } from "drizzle-orm";
import type { DbOrTx } from "@/db/client";
import { deals } from "@/db/schema";
import { writeAudit } from "@/modules/activities/service";

function isLeap(y: number): boolean {
  return (y % 4 === 0 && y % 100 !== 0) || y % 400 === 0;
}

const MONTH_DAYS = [31, 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];

/**
 * `months` calendar months after revenue was first collected (`referral_period_months`), clamped to the
 * last day of a short month: + 1 month is. No Date arithmetic, so no time zone can move it.
 * Null for a blank or malformed start.
 */
export function referralPeriodEnd(start: string | null | undefined, months: number): string | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec((start ?? "").trim());
  if (!m) return null;
  const index = Number(m[1]) * 12 + Number(m[2]) - 1 + months;
  const year = Math.floor(index / 12);
  const month = (index % 12) + 1;
  const lastDay = month === 2 && isLeap(year) ? 29 : MONTH_DAYS[month - 1]!;
  const day = Math.min(Number(m[3]), lastDay);
  return `${String(year).padStart(4, "0")}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
}

/** False when either date is missing. */
export function isPastReferralPeriod(paidOn: string | null, end: string | null): boolean {
  if (!paidOn || !end) return false;
  return paidOn > end; // ISO YYYY-MM-DD compares lexicographically
}

/**
 * "" clears it. Only an admin or the deal owner may set it, and a partner must be attributed first.
 * Audited.
 */
export async function setReferralRevenueStart(
  tx: DbOrTx,
  input: { dealId: string; date: string | null },
  actor: { userId: string; role: Role },
  now = new Date(),
): Promise<{ ok: true }> {
  const deal = (
    await tx
      .select({
        ownerId: deals.ownerId,
        partnerId: deals.partnerId,
        current: deals.referralRevenueStartedOn,
      })
      .from(deals)
      .where(eq(deals.id, input.dealId))
      .limit(1)
  )[0];
  if (!deal) throw new Error("deal_not_found");
  if (actor.role !== "admin" && deal.ownerId !== actor.userId) throw new Error("forbidden");
  if (!deal.partnerId) throw new Error("no_partner_attributed");

  const raw = (input.date ?? "").trim();
  const date = raw === "" ? null : raw;
  if (date !== null && !/^\d{4}-\d{2}-\d{2}$/.test(date)) throw new Error("referral_date_invalid");

  await tx
    .update(deals)
    .set({ referralRevenueStartedOn: date, updatedAt: now })
    .where(eq(deals.id, input.dealId));

  await writeAudit(tx, {
    actorUserId: actor.userId,
    action: "deal.referral_revenue_start_set",
    entityType: "deal",
    entityId: input.dealId,
    before: { referralRevenueStartedOn: deal.current },
    after: { referralRevenueStartedOn: date },
  });
  return { ok: true };
}
