import { eq } from "drizzle-orm";
import { newId } from "@/common/ids";
import { parseAmountToCentimes } from "@/common/money";
import type { DbOrTx } from "@/db/client";
import { deals, proposals } from "@/db/schema";
import { writeAudit } from "@/modules/activities/service";
import { resolveCurrency } from "@/modules/settings/registry";
import { proposalInputSchema, type ProposalInput } from "./validation";
import type { Proposal } from "./repository";

/**
 * Runs in the caller's transaction. The deal is looked up first for a clear error and to inherit its
 * currency.
 */
export async function createProposal(
  tx: DbOrTx,
  input: ProposalInput,
  actorUserId?: string | null,
): Promise<string> {
  const data = proposalInputSchema.parse(input);

  const deal = (
    await tx
      .select({ id: deals.id, currency: deals.currency })
      .from(deals)
      .where(eq(deals.id, data.dealId))
      .limit(1)
  )[0];
  if (!deal) throw new Error("Opportunity not found");

  const id = newId("prop");
  await tx.insert(proposals).values({
    id,
    dealId: data.dealId,
    name: data.name.trim(),
    proposalDate: data.proposalDate ?? null,
    status: data.status?.trim() || null,
    valueCentimes: data.value ? parseAmountToCentimes(data.value) : null,
    // Blank inherits the opportunity's currency, not the instance default. A stated one must be one the
    // instance bills in, except the opportunity's own code, which is always accepted.
    currency: await resolveCurrency(tx, data.currency, deal.currency),
    notes: data.notes?.trim() || null,
    fileName: data.fileName ?? null,
    storedName: data.storedName ?? null,
    contentType: data.contentType ?? null,
    sizeBytes: data.sizeBytes ?? null,
    createdBy: actorUserId ?? null,
  });

  await writeAudit(tx, {
    actorUserId: actorUserId ?? null,
    action: "proposal.created",
    entityType: "proposal",
    entityId: id,
    after: { dealId: data.dealId, name: data.name, hasFile: Boolean(data.storedName) },
  });

  return id;
}

/**
 * Returns the removed row so the caller can unlink its file, or null; orphaned bytes are never served. A
 * built quote (it has a `quote_no`) can only go while it is a draft: the number is a per-deal high-water
 * mark, so deleting a sent one would give two documents the same number, and sent quotes are counted in
 * reports. Mark it `rejected` instead. An uploaded document has no number and no other way out, so it goes
 * whatever its status.
 */
export async function deleteProposal(
  tx: DbOrTx,
  id: string,
  actorUserId?: string | null,
): Promise<Proposal | null> {
  const existing = (
    await tx.select().from(proposals).where(eq(proposals.id, id)).limit(1)
  )[0];
  if (!existing) return null;

  if (existing.quoteNo !== null && existing.status !== "draft") {
    throw new Error("Only a draft quote can be removed. Mark it rejected instead.");
  }

  await tx.delete(proposals).where(eq(proposals.id, id));
  await writeAudit(tx, {
    actorUserId: actorUserId ?? null,
    action: "proposal.deleted",
    entityType: "proposal",
    entityId: id,
    // The number is the only record left of which quote this was, and the next quote may reuse it.
    before: { dealId: existing.dealId, name: existing.name, quoteNo: existing.quoteNo },
  });

  return existing;
}
