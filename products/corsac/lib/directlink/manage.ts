import { and, eq, isNotNull, isNull } from "drizzle-orm";
import { newToken } from "@codefox/shared/auth/tokens.ts";
import { env } from "@/lib/config/env";
import type { DbOrTx } from "@/lib/db/client";
import { isUniqueViolation } from "@codefox/shared/http/action";
import { documents, recipients } from "@/lib/db/schema";
import { InvalidStateError } from "@/lib/documents/service";
import { refuseOnPlayground } from "@/lib/playground";

/**
 * The owner's side of a template's direct link (spec §8): mint the public
 * `/s/<slug>` and revoke it. `service.ts` beside this is the visitor's side.
 *
 * Both POST/DELETE /api/v1/templates/{id}/direct-link and the MCP tools call
 * these, so the two surfaces cannot disagree about the single-signer rule or
 * about what revoking clears. Neither writes an audit event: a template has no
 * signing ceremony to evidence, and no surface has ever recorded one for this
 * (the MCP audit rail still records the tool call itself). Ownership is the
 * caller's check — both callers resolve the template against their identity
 * first.
 */

/**
 * Slug: 12 lowercase-alphanumeric chars derived from newToken() — the
 * shared id alphabet case-folds onto [a-z0-9], so lowercasing IS the
 * filter (~62 bits; the slug gates an OTP-proven flow, spec §8).
 */
const mintSlug = () => newToken().toLowerCase().slice(0, 12);

export const directLinkUrl = (slug: string): string => `${env().BASE_URL}/s/${slug}`;

/**
 * Idempotent mint. v1 restriction: single-role templates only, refused as an
 * InvalidStateError (422 on the REST side). The guarded UPDATE (fill a NULL
 * slot, read back the one winner) is the idempotency — a second call returns
 * the slug the first one minted.
 */
export async function mintDirectLink(
  dbx: DbOrTx,
  templateId: string,
): Promise<{ slug: string; url: string; created: boolean }> {
  // A direct link lets a stranger sign: never on the playground, where only the sender may.
  refuseOnPlayground("Direct links");
  const rows = await dbx.select().from(recipients).where(eq(recipients.documentId, templateId));
  const signers = rows.filter((r) => r.role === "signer");
  // An approver or viewer would need a turn after a stranger signs; a direct
  // link has nobody to invite them, so the template is refused rather than
  // minting a document that can never complete.
  if (rows.some((r) => r.role === "approver" || r.role === "viewer"))
    throw new InvalidStateError(
      "Direct links support signer and cc roles only; this template has an approver or viewer",
    );
  if (signers.length !== 1)
    throw new InvalidStateError(
      `Direct links require a template with exactly one signer role (v1); this template has ${signers.length}`,
    );
  const [before] = await dbx
    .select({ slug: documents.directLinkSlug })
    .from(documents)
    .where(eq(documents.id, templateId));
  if (!before?.slug) {
    // Retried only for a cross-template slug collision on the unique column;
    // a concurrent mint on THIS template just matches zero rows and reads
    // back the winner below.
    for (let attempt = 0; ; attempt++) {
      try {
        await dbx
          .update(documents)
          .set({ directLinkSlug: mintSlug() })
          .where(and(eq(documents.id, templateId), isNull(documents.directLinkSlug)));
        break;
      } catch (e) {
        if (!isUniqueViolation(e) || attempt >= 4) throw e;
      }
    }
  }
  const [row] = await dbx
    .select({ slug: documents.directLinkSlug })
    .from(documents)
    .where(eq(documents.id, templateId));
  // Gone again only if a concurrent revoke cleared it — honest 500 beats
  // serving "/s/null" as a real URL.
  if (!row?.slug) throw new Error(`direct-link slug vanished during mint: ${templateId}`);
  return { slug: row.slug, url: directLinkUrl(row.slug), created: !before?.slug };
}

/** Clear the slug — the public URL 404s from now on. Idempotent; true when there was one. */
export async function revokeDirectLink(dbx: DbOrTx, templateId: string): Promise<boolean> {
  const cleared = await dbx
    .update(documents)
    .set({ directLinkSlug: null })
    .where(and(eq(documents.id, templateId), isNotNull(documents.directLinkSlug)))
    .returning({ id: documents.id });
  return cleared.length > 0;
}
