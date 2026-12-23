import { and, eq, isNull } from "drizzle-orm";
import { normalizeEmail } from "@/common/normalize";
import type { DbOrTx } from "@/db/client";
import { deals, pipelineStages } from "@/db/schema";
import { isColleague } from "@/modules/capture/colleague";
import { enqueueJob } from "@/modules/jobs/service";

/**
 * A closing document (a kind that closes the deal, `modules/paper/kinds.ts`) came back signed. The stamp
 * and trigger keep the names `sow_signed_at` and `sow_signed`, which saved rules and reports hold. Two
 * paths write it: the suite's `document.completed`, and the nightly `paper.sync`, which covers only
 * Fennec's own paper. The first to write the stamp fires the `sow_signed` rules; everything after does
 * nothing, so they fire once per deal, ever. The stamp moves no stage: that stays a person's decision.
 */
interface SowSignature {
  dealId: string;
  documentId: string;
  documentTitle: string;
  /** Corsac's completion time, never the time we heard about it. */
  signedAt: Date;
  /** On the client's side, by name. Never an address. */
  signers: string[];
}

export async function recordClosingSigned(tx: DbOrTx, sig: SowSignature): Promise<boolean> {
  const [row] = await tx
    .update(deals)
    .set({ sowSignedAt: sig.signedAt, sowCorsacDocumentId: sig.documentId, updatedAt: new Date() })
    .where(and(eq(deals.id, sig.dealId), isNull(deals.sowSignedAt)))
    .returning({ contactId: deals.contactId, stageId: deals.stageId });
  if (!row) return false;

  const [stage] = await tx
    .select({ slug: pipelineStages.slug })
    .from(pipelineStages)
    .where(eq(pipelineStages.id, row.stageId))
    .limit(1);
  await enqueueJob(
    tx,
    "automation.evaluate",
    {
      trigger: "sow_signed",
      dealId: sig.dealId,
      contactId: row.contactId,
      stageSlug: stage?.slug ?? null,
      documentId: sig.documentId,
      documentTitle: sig.documentTitle,
      signedAt: sig.signedAt.toISOString(),
      signers: sig.signers,
    },
    { idempotencyKey: `sow-signed:${sig.dealId}` },
  );
  return true;
}

/**
 * Our own signatory is left out; when nobody but us signed, everybody is named. A signer with no name, or
 * whose "name" is an address, is left out: this is shown on lock screens.
 */
export async function counterpartyNames(
  tx: DbOrTx,
  people: Array<{ name: string | null; email: string }>,
): Promise<string[]> {
  const theirs: string[] = [];
  const everyone: string[] = [];
  for (const person of people) {
    const name = person.name?.trim();
    // Fennec binds a signer with no name by their address, so Corsac can hand that back as the "name".
    if (!name || name.includes("@")) continue;
    everyone.push(name);
    const email = normalizeEmail(person.email);
    if (!email || !(await isColleague(tx, email))) theirs.push(name);
  }
  return [...new Set(theirs.length > 0 ? theirs : everyone)];
}
