import type { Role } from "@codefox/shared/access";
import { eq, sql } from "drizzle-orm";
import type { DbOrTx } from "@/db/client";
import { deals, partnerPayouts, partners } from "@/db/schema";
import { writeAudit } from "@/modules/activities/service";
import { getSettings, type PartnerPoolSplit } from "@/modules/settings/registry";

/*
 * The pool is `partner_commission_pool_pct`: the whole sales-commission pool on
 * a self-sourced deal, as a percentage, with the partner's share carved *out*
 * of it (PRD §4) rather than added on top. It falls back to 0, no pool. Every
 * function here takes the one value its caller resolved, so a page cannot
 * validate against one pool and draw another. 0 means the instance runs no
 * pool: a share is capped only at 100 and has no sales residual beside it.
 */

/**
 * The most a partner's share can be: the pool, or 100 where there is none —
 * the same ceiling a partner's standing rate has (`partners/validation.ts`).
 */
export function partnerPctCeiling(poolPct: number): number {
  return poolPct > 0 ? poolPct : 100;
}

/**
 * The three numbers that make the model legible on one line: the pool =
 * partner + sales residual. The residual is DERIVED (never stored) so the two
 * cannot drift apart, and it is null without a pool, where there is no sales
 * side to show. Pure — one runnable test guards the arithmetic.
 */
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
  // Derive the residual in integer basis points, not `pool - partner` — a plain
  // float subtraction widens many two-decimal rates (20 − 2.01 = 17.990000000000002),
  // and this value is rendered verbatim. Two decimals in, two decimals out.
  const residualBp = Math.round(poolPct * 100) - Math.round(partner * 100);
  return {
    poolPct,
    partnerPct: partner,
    salesResidualPct: poolPct > 0 ? residualBp / 100 : null,
  };
}

/**
 * What the partner's share of a deal comes to, in the deal's minor units.
 * Worked in basis points because a share can carry decimals (a third of a pool
 * of 20 is 6.67%) and `BigInt(6.67)` throws: the page that multiplied by
 * `BigInt(pct)` stopped opening the moment such a share was confirmed. The
 * column is numeric(5,2), so a share is a whole number of basis points (the
 * round only sheds float noise: 1.12 × 100 is 112.00000000000001) and the
 * result is exact; a fraction of a centime is dropped, as it always was.
 */
export function expectedCommissionCentimes(valueCentimes: bigint, pct: string | number): bigint {
  return (valueCentimes * BigInt(Math.round(Number(pct) * 100))) / 10_000n;
}

/**
 * How a partner is paid (PART-12): a share of the pool agreed on each
 * deal (every partner before migration 0211, and the default), or a fixed
 * amount per won deal in its own currency. A fixed partner's deals have no
 * share to agree: the amount on the partner is the agreement.
 */
export type CommissionTerms =
  | { kind: "share"; pct: string | null }
  | { kind: "fixed"; amountCentimes: bigint; currency: string };

/** A partner row's terms. A fixed row the 0211 check let through always has both. */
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
 * What the partner is expected to be paid on one deal, and in what currency:
 * the agreed share of its value, or the fixed amount once the deal is won.
 * Null while there is nothing to expect (no agreed share or no value; a fixed
 * partner's deal not won yet). The payout ledger stays the truth; this is only
 * what the deal page measures it against.
 */
export function expectedPartnerPayout(
  deal: { valueCentimes: bigint | null; currency: string; partnerPct: string; agreed: boolean; won: boolean },
  terms: CommissionTerms,
): { centimes: bigint; currency: string } | null {
  if (terms.kind === "fixed") return deal.won ? { centimes: terms.amountCentimes, currency: terms.currency } : null;
  if (!deal.agreed || deal.valueCentimes === null) return null;
  return { centimes: expectedCommissionCentimes(deal.valueCentimes, deal.partnerPct), currency: deal.currency };
}

/** True where the deal's partner is paid a share agreed deal by deal, not a fixed amount per won deal (PART-12). */
export function partnerSharesSql(partnerId: typeof deals.partnerId) {
  return sql`NOT EXISTS (SELECT 1 FROM partners fixed WHERE fixed.id = ${partnerId} AND fixed.commission_kind = 'fixed')`;
}

/** The currency a payout on a deal is recorded in: the fixed amount's, else the deal's. */
export function payoutCurrency(dealCurrency: string, terms: CommissionTerms): string {
  return terms.kind === "fixed" ? terms.currency : dealCurrency;
}

/**
 * How many share the pool equally under `split` (`partner_pool_split`,
 * PART-06): the partner alone; the partner and their owner, who brought them;
 * or those two and the head of sales (an admin), who is counted once when they
 * are the owner. The last is Codefox's rule (Bastian's decisions #3 + #5), a
 * row on its own instance (migration 0201).
 */
function poolParticipants(split: PartnerPoolSplit, broughtByHeadOfSales: boolean): number {
  if (split === "partner") return 1;
  if (split === "partner_and_owner") return 2;
  return broughtByHeadOfSales ? 2 : 3;
}

/**
 * The suggested partner share for a new deal. Only a suggestion: a human
 * confirms the percentage on every deal.
 *
 * With a pool it is the pool split equally among `poolParticipants`: under
 * Codefox's rule and a pool of 20, say, 20/2 = 10% each when the head of sales
 * brought the partner, else 20/3 = 6.67%.
 *
 * Without a pool there is nothing to split, so it is the partner's own standing
 * rate, or blank when they have none. Returns a trimmed numeric string ("6.67").
 */
export function defaultPartnerPct(
  broughtByHeadOfSales: boolean,
  poolPct: number,
  standingPct: string | null,
  split: PartnerPoolSplit,
): string {
  if (poolPct <= 0) return standingPct == null ? "" : String(Number(standingPct));
  const participants = poolParticipants(split, broughtByHeadOfSales);
  // Two-decimal basis points, trimmed — never a float artefact.
  const bp = Math.round((poolPct / participants) * 100);
  return String(bp / 100);
}

/**
 * Validate a partner percentage: 0.00 ≤ pct ≤ the ceiling, numeric (kept a
 * string, no float). Throws `partner_pct_out_of_range` on anything else — a
 * value above the pool would produce a negative sales commission and must be
 * rejected at confirmation, not merely warned about (PRD §4, §8).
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
 * Set and confirm a deal's partner percentage in one audited action (PRD §8).
 * The percentage is binding only once confirmed, which is what this records.
 *
 * Rejections: no partner attributed (`no_partner_attributed`), a value outside
 * 0 to the instance's pool (`partner_pct_out_of_range`), or a caller who is
 * neither an admin nor the deal's owner (`forbidden`, PRD §12). Confirming also
 * clears any attribution conflict flag — a human has now accepted the deal's
 * partner and its rate.
 *
 * Money is at stake, so every confirmation is fully reconstructable: the audit
 * carries the old and new value, the actor and the timestamp.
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
  // A partner paid a fixed amount per won deal has no share to agree (PART-12).
  const kind = (await tx.select({ kind: partners.commissionKind }).from(partners).where(eq(partners.id, deal.partnerId)).limit(1))[0]?.kind;
  if (kind === "fixed") throw new Error("partner_paid_fixed_amount");

  // Read in this transaction, so the pool a share is checked against is the
  // one standing when it is written.
  const pct = normalizePartnerPct(input.partnerPct, (await getSettings(tx)).partnerCommissionPoolPct);

  // AC #15: changing an already-confirmed rate on a deal that has payouts needs
  // an explicit extra confirmation, and the audit notes payouts already existed.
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
