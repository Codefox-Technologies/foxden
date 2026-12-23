import type { Role } from "@codefox/shared/access";
import { eq, sql } from "drizzle-orm";
import type { DbOrTx } from "@/db/client";
import { deals, partnerPayouts, partners } from "@/db/schema";
import { writeAudit } from "@/modules/activities/service";
import { getSettings, type PartnerPoolSplit } from "@/modules/settings/registry";

/*
 * `partner_commission_pool_pct` is the whole sales commission on a self-sourced deal, and the partner's
 * share is carved out of it, not added on top. 0 means no pool: a share is capped only at 100 and has no
 * residual. Every function takes the value its caller resolved, so a page cannot validate against one pool
 * and draw another.
 */

/**
 * The pool, or 100 where there is none; the same ceiling as a partner's standing rate
 * (`partners/validation.ts`).
 */
export function partnerPctCeiling(poolPct: number): number {
  return poolPct > 0 ? poolPct : 100;
}

/** The residual is derived, never stored, so the two cannot drift apart. Null without a pool. */
export function commissionSplit(
  partnerPct: string | number,
  poolPct: number,
): {
  poolPct: number;
  partnerPct: number;
  salesResidualPct: number | null;
} {
  const raw = typeof partnerPct === "number" ? partnerPct : Number(partnerPct);
  const partner = Number.isFinite(raw) ? raw : 0;
  // In integer basis points: a float subtraction widens many two-decimal rates (20 - 2.01 =
  // 17.990000000000002), and this value is shown as it is.
  const residualBp = Math.round(poolPct * 100) - Math.round(partner * 100);
  return {
    poolPct,
    partnerPct: partner,
    salesResidualPct: poolPct > 0 ? residualBp / 100 : null,
  };
}

/**
 * In the deal's minor units. Worked in basis points, because a share can carry decimals and `BigInt(6.67)`
 * throws. The round only sheds float noise; a fraction of a centime is dropped.
 */
export function expectedCommissionCentimes(valueCentimes: bigint, pct: string | number): bigint {
  return (valueCentimes * BigInt(Math.round(Number(pct) * 100))) / 10_000n;
}

/**
 * A share of the pool agreed on each deal, or a fixed amount per won deal in its own currency. A fixed
 * partner's deals have no share to agree.
 */
export type CommissionTerms =
  | { kind: "share"; pct: string | null }
  | { kind: "fixed"; amountCentimes: bigint; currency: string };

/** The check of migration 0211 means a fixed row always has both the amount and the currency. */
export function commissionTerms(p: {
  commissionKind: string;
  commissionPct: string | null;
  commissionFixedCentimes: bigint | null;
  commissionFixedCurrency: string | null;
}): CommissionTerms {
  return p.commissionKind === "fixed" && p.commissionFixedCentimes != null && p.commissionFixedCurrency
    ? { kind: "fixed", amountCentimes: p.commissionFixedCentimes, currency: p.commissionFixedCurrency }
    : { kind: "share", pct: p.commissionPct };
}

/**
 * The agreed share of the deal's value, or the fixed amount once it is won. Null while there is nothing to
 * expect. The payout ledger stays the truth.
 */
export function expectedPartnerPayout(
  deal: { valueCentimes: bigint | null; currency: string; partnerPct: string; agreed: boolean; won: boolean },
  terms: CommissionTerms,
): { centimes: bigint; currency: string } | null {
  if (terms.kind === "fixed") return deal.won ? { centimes: terms.amountCentimes, currency: terms.currency } : null;
  if (!deal.agreed || deal.valueCentimes === null) return null;
  return { centimes: expectedCommissionCentimes(deal.valueCentimes, deal.partnerPct), currency: deal.currency };
}

/** Not a fixed amount per won deal. */
export function partnerSharesSql(partnerId: typeof deals.partnerId) {
  return sql`NOT EXISTS (SELECT 1 FROM partners fixed WHERE fixed.id = ${partnerId} AND fixed.commission_kind = 'fixed')`;
}

/** The fixed amount's, else the deal's. */
export function payoutCurrency(dealCurrency: string, terms: CommissionTerms): string {
  return terms.kind === "fixed" ? terms.currency : dealCurrency;
}

/**
 * Under `partner_pool_split`: the partner alone; the partner and their owner; or those two and the head of
 * sales (an admin), counted once when they are the owner.
 */
function poolParticipants(split: PartnerPoolSplit, broughtByHeadOfSales: boolean): number {
  if (split === "partner") return 1;
  if (split === "partner_and_owner") return 2;
  return broughtByHeadOfSales ? 2 : 3;
}

/**
 * Only a suggestion: a human confirms the percentage on every deal. With a pool, the pool split equally
 * among `poolParticipants`; without one, the partner's own standing rate, or blank. A trimmed numeric
 * string ("6.67").
 */
export function defaultPartnerPct(
  broughtByHeadOfSales: boolean,
  poolPct: number,
  standingPct: string | null,
  split: PartnerPoolSplit,
): string {
  if (poolPct <= 0) return standingPct == null ? "" : String(Number(standingPct));
  const participants = poolParticipants(split, broughtByHeadOfSales);
  // Two-decimal basis points, never a float artefact.
  const bp = Math.round((poolPct / participants) * 100);
  return String(bp / 100);
}

/**
 * A string, never a float. Throws `partner_pct_out_of_range` outside 0 to the ceiling: a share above the
 * pool would make the sales commission negative.
 */
export function normalizePartnerPct(raw: string, poolPct: number): string {
  const v = (raw ?? "").trim();
  const n = Number(v);
  if (v === "" || !Number.isFinite(n) || n < 0 || n > partnerPctCeiling(poolPct)) {
    throw new Error("partner_pct_out_of_range");
  }
  return v;
}

/**
 * The percentage is binding only once confirmed. Refused with no partner attributed
 * (`no_partner_attributed`), a value out of range, or a caller who is neither an admin nor the deal's
 * owner (`forbidden`). Also clears any attribution conflict. The audit carries the old and new value.
 */
export async function confirmPartnerPercentage(
  tx: DbOrTx,
  input: { dealId: string; partnerPct: string; extraConfirm?: boolean },
  actor: { userId: string; role: Role },
  now = new Date(),
): Promise<{ ok: true }> {
  const deal = (
    await tx
      .select({
        ownerId: deals.ownerId,
        partnerId: deals.partnerId,
        partnerPct: deals.partnerPct,
        confirmedAt: deals.partnerPctConfirmedAt,
      })
      .from(deals)
      .where(eq(deals.id, input.dealId))
      .limit(1)
  )[0];
  if (!deal) throw new Error("deal_not_found");
  if (actor.role !== "admin" && deal.ownerId !== actor.userId) throw new Error("forbidden");
  if (!deal.partnerId) throw new Error("no_partner_attributed");
  // A partner paid a fixed amount per won deal has no share to agree.
  const kind = (await tx.select({ kind: partners.commissionKind }).from(partners).where(eq(partners.id, deal.partnerId)).limit(1))[0]?.kind;
  if (kind === "fixed") throw new Error("partner_paid_fixed_amount");

  // Read in this transaction, so the pool is the one standing when the share is written.
  const pct = normalizePartnerPct(input.partnerPct, (await getSettings(tx)).partnerCommissionPoolPct);

  // Changing a confirmed rate on a deal that has payouts needs an explicit extra confirmation, and the audit
  // notes the payouts.
  const isChange = deal.confirmedAt != null && Number(deal.partnerPct) !== Number(pct);
  let payoutsExisted = false;
  if (isChange) {
    payoutsExisted =
      ((
        await tx
          .select({ n: sql<number>`count(*)::int` })
          .from(partnerPayouts)
          .where(eq(partnerPayouts.dealId, input.dealId))
      )[0]?.n ?? 0) > 0;
    if (payoutsExisted && !input.extraConfirm) throw new Error("payouts_exist_confirm_required");
  }

  await tx
    .update(deals)
    .set({
      partnerPct: pct,
      partnerPctConfirmedAt: now,
      partnerPctConfirmedBy: actor.userId,
      partnerAttributionConflict: false,
      updatedAt: now,
    })
    .where(eq(deals.id, input.dealId));

  await writeAudit(tx, {
    actorUserId: actor.userId,
    action: "deal.partner_pct_confirmed",
    entityType: "deal",
    entityId: input.dealId,
    before: { partnerPct: deal.partnerPct, confirmedAt: deal.confirmedAt },
    after: { partnerPct: pct, ...(payoutsExisted ? { payoutsExisted: true } : {}) },
  });
  return { ok: true };
}
