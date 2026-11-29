import type { Role } from "@codefox/shared/access";
import { eq } from "drizzle-orm";
import { newId } from "@/common/ids";
import type { DbOrTx } from "@/db/client";
import { deals, partnerPayouts, partners } from "@/db/schema";
import { writeAudit } from "@/modules/activities/service";
import { commissionTerms, payoutCurrency } from "./commission";

/**
 * Parse a signed minor-units amount (money is bigint centimes, string at the
 * boundary). Negative = a clawback. Zero and non-integers are rejected — a
 * ledger entry that moves nothing is a mistake, not an entry.
 */
export function parsePayoutAmount(raw: string): bigint {
  const v = (raw ?? "").trim();
  if (!/^-?\d+$/.test(v)) throw new Error("payout_amount_invalid");
  const n = BigInt(v);
  if (n === 0n) throw new Error("payout_amount_invalid");
  return n;
}

/**
 * Record a payout (or a clawback — a negative amount) against a deal's partner
 * (PRD §9). Authoritative. The currency is copied from the deal at entry time
 * (or is the partner's fixed amount's, PART-12),
 * never summed across currencies later. Only an admin or the deal owner may
 * record one (PRD §12); every entry is attributed and audited.
 */
export async function recordPartnerPayout(
  tx: DbOrTx,
  input: {
    dealId: string;
    amountCentimes: string;
    paidOn: string;
    reference?: string | null;
    notes?: string | null;
  },
  actor: { userId: string; role: Role },
): Promise<{ payoutId: string }> {
  const deal = (
    await tx
      .select({
        ownerId: deals.ownerId,
        partnerId: deals.partnerId,
        dealCurrency: deals.currency,
        commissionKind: partners.commissionKind,
        commissionPct: partners.commissionPct,
        commissionFixedCentimes: partners.commissionFixedCentimes,
        commissionFixedCurrency: partners.commissionFixedCurrency,
      })
      .from(deals)
      .leftJoin(partners, eq(partners.id, deals.partnerId))
      .where(eq(deals.id, input.dealId))
      .limit(1)
  )[0];
  if (!deal) throw new Error("deal_not_found");
  if (actor.role !== "admin" && deal.ownerId !== actor.userId) throw new Error("forbidden");
  if (!deal.partnerId) throw new Error("no_partner_attributed");
  // A fixed amount per won deal is paid in its own currency (PART-12), a share in the deal's.
  const currency = payoutCurrency(deal.dealCurrency, commissionTerms({ ...deal, commissionKind: deal.commissionKind ?? "share" }));

  const amount = parsePayoutAmount(input.amountCentimes);
  const paidOn = (input.paidOn ?? "").trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(paidOn)) throw new Error("payout_date_invalid");

  const id = newId("ppo");
  await tx.insert(partnerPayouts).values({
    id,
    partnerId: deal.partnerId,
    dealId: input.dealId,
    amountCentimes: amount,
    currency,
    paidOn,
    reference: input.reference || null,
    notes: input.notes || null,
    createdBy: actor.userId,
  });

  await writeAudit(tx, {
    actorUserId: actor.userId,
    action: "partner_payout.recorded",
    entityType: "partner_payout",
    entityId: id,
    after: {
      partnerId: deal.partnerId,
      dealId: input.dealId,
      amountCentimes: amount.toString(),
      currency,
      clawback: amount < 0n,
    },
  });
  return { payoutId: id };
}
