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
 * Create a proposal on an Opportunity — an uploaded file, a metadata-only
 * record, or both (Bastian's "upload OR create"). Runs in the caller's
 * transaction and is audited. The FK also guards the deal, but we look it up
 * first for a clear error and to inherit its currency when none is given.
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
    // Blank inherits the Opportunity's currency rather than the instance
    // default, so a proposal cannot be filed in a currency its own deal is not
    // billed in. A stated one still has to be one the instance bills in.
    // The opportunity's own code is always acceptable here, even if the
    // workspace has since dropped it — the proposal is priced with the deal.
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
 * Delete a proposal. Returns the removed row (so the caller can also unlink its
 * file) or null if it didn't exist. Audited. ponytail: file cleanup is left to
 * the caller/route — orphaned bytes are harmless and never served (no DB row
 * points at them); add a sweep only if disk pressure ever shows up.
 *
 * A built quote (it has a `quote_no`) can only go while it is still a draft,
 * and the rule lives here rather than in the callers because this is the only
 * removal code in the app — the deal page, the MCP tool and whatever calls it
 * next all route through here. Two things break if a sent quote can be
 * deleted: `quote_no` is a per-deal high-water mark, so dropping the latest one
 * hands its number to the next quote and the customer ends up holding two
 * different documents both called #2; and a quote marked sent, accepted or
 * rejected is counted in Reports → Proposals Sent, so removing it silently
 * rewrites a month that has been reported. A quote that really is off the
 * table is `rejected`: the status vocabulary already has the word, and that is
 * the paper trail.
 *
 * An uploaded document has no number to hand on and no other way out at all:
 * the module has no `updateProposal`, and every quote write refuses a row with
 * a null `quote_no`. So it goes whatever its status says.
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
    // The number goes in the trail too: it is the only record left of which
    // quote this was once the row is gone, and it is the one the next quote on
    // this deal may reuse.
    before: { dealId: existing.dealId, name: existing.name, quoteNo: existing.quoteNo },
  });

  return existing;
}
