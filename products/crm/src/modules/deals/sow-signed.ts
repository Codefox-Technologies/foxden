import { and, eq, isNull } from "drizzle-orm";
import { normalizeEmail } from "@/common/normalize";
import type { DbOrTx } from "@/db/client";
import { deals, pipelineStages } from "@/db/schema";
import { isColleague } from "@/modules/capture/colleague";
import { enqueueJob } from "@/modules/jobs/service";

/**
 * Play 18 — "the signature closes the loop", its first rung: the deal learns
 * that a closing document came back signed: a paper kind its pipeline marks
 *  as closing the deal (DEAL-11; `modules/paper/kinds.ts`), such as an SOW. The
 * stamp and the rule trigger keep the SOW's names, `deals.sow_signed_at` and
 * `sow_signed`, which saved rules and reports hold.
 *
 * Two paths can see the signature. The live one is the suite rail's
 * `document.completed`, the moment Corsac seals it. The backstop is the 03:30
 * `paper.sync`, which asks Corsac about every open paper — so it only ever
 * covers Fennec's own, never one made by hand in Corsac. Whichever gets
 * there first writes the stamp; everything after it — a redelivery, the other
 * path, a retry — finds it written and does nothing. Only that first write
 * fires the `sow_signed` rules, so what a rule does with it (propose the win)
 * happens once per deal, ever.
 *
 * The stamp moves nothing. A signature is evidence; the stage stays a decision
 * somebody at Codefox makes looking at it (see `processCorsacDocument`).
 */
interface SowSignature {
  dealId: string;
  documentId: string;
  documentTitle: string;
  /** Corsac's completion time — never the time we heard about it. */
  signedAt: Date;
  /** Who signed on the client's side, by name. Never an address. */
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
 * The client's side of the signature, by name. Our own signatory countersigns
 * every SOW, and "signed by Anselm" is not the news; when nobody but us signed
 * (a test, or a document Corsac lists oddly) everybody is named rather than
 * nobody. A signer with no name — or whose "name" is an address — is left
 * out: a name is all this ever shows, on a lock screen included.
 */
export async function counterpartyNames(
  tx: DbOrTx,
  people: Array<{ name: string | null; email: string }>,
): Promise<string[]> {
  const theirs: string[] = [];
  const everyone: string[] = [];
  for (const person of people) {
    const name = person.name?.trim();
    // Fennec binds a signer with no name by their address, so Corsac can hand
    // that back as the "name" — and it would ride into a push on a lock screen.
    if (!name || name.includes("@")) continue;
    everyone.push(name);
    const email = normalizeEmail(person.email);
    if (!email || !(await isColleague(tx, email))) theirs.push(name);
  }
  return [...new Set(theirs.length > 0 ? theirs : everyone)];
}
