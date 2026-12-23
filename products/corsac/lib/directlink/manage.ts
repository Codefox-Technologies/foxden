import { and, eq, isNotNull, isNull } from "drizzle-orm";
import { newToken } from "@codefox/shared/auth/tokens.ts";
import { env } from "@/lib/config/env";
import type { DbOrTx } from "@/lib/db/client";
import { isUniqueViolation } from "@codefox/shared/http/action";
import { documents, recipients } from "@/lib/db/schema";
import { InvalidStateError } from "@/lib/documents/service";
import { refuseOnPlayground } from "@/lib/playground";

/**
 * Ownership is the caller's check: resolve the template against the caller's identity first. Neither call
 * writes an audit event, because a template has no signing ceremony to evidence.
 */

/**
 * newToken's alphabet case-folds onto [a-z0-9], so lowercasing is the filter. ~62 bits is enough: the slug
 * leads to a flow that also needs an emailed code.
 */
const mintSlug = () => newToken().toLowerCase().slice(0, 12);

const directLinkUrl = (slug: string): string => `${env().BASE_URL}/s/${slug}`;

/**
 * Single-role templates only. The guarded UPDATE (fill a NULL slot, read back the winner) is the idempotency:
 * a second call returns the slug the first one minted.
 */
export async function mintDirectLink(
  dbx: DbOrTx,
  templateId: string,
): Promise<{ slug: string; url: string; created: boolean }> {
  // A direct link lets a stranger sign: never on the playground.
  refuseOnPlayground("Direct links");
  const rows = await dbx.select().from(recipients).where(eq(recipients.documentId, templateId));
  const signers = rows.filter((r) => r.role === "signer");
  // Nobody would invite an approver or viewer after a stranger signs, so the document could never complete.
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
    // Retried only for a slug collision with another template; a concurrent mint on this one matches zero rows and
    // reads back the winner.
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
  // Gone again only if a concurrent revoke cleared it: an error, never "/s/null" as a real URL.
  if (!row?.slug) throw new Error(`direct-link slug vanished during mint: ${templateId}`);
  return { slug: row.slug, url: directLinkUrl(row.slug), created: !before?.slug };
}

/** The public URL answers 404 from now on. Idempotent; true when there was one. */
export async function revokeDirectLink(dbx: DbOrTx, templateId: string): Promise<boolean> {
  const cleared = await dbx
    .update(documents)
    .set({ directLinkSlug: null })
    .where(and(eq(documents.id, templateId), isNotNull(documents.directLinkSlug)))
    .returning({ id: documents.id });
  return cleared.length > 0;
}
