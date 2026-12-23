import { and, asc, eq, type SQL } from "drizzle-orm";
import sanitizeHtml from "sanitize-html";
import { newId } from "@/common/ids";
import type { DbOrTx } from "@/db/client";
import { emailTemplates } from "@/db/schema";

/**
 * Sanitized on write, because any user can edit a template and the body is later injected into a live
 * `contentEditable`: a stored `<img onerror=…>` would run in the viewer's session. Only the tags the
 * editor produces are allowed. `{{var}}` placeholders are plain text and survive.
 */
export function sanitizeTemplateHtml(html: string): string {
  return sanitizeHtml(html, {
    allowedTags: ["p", "br", "b", "strong", "i", "em", "u", "ul", "ol", "li", "a", "span"],
    allowedAttributes: { a: ["href", "target", "rel"] },
    allowedSchemes: ["http", "https", "mailto"],
  });
}

/** Bodies are HTML, exactly what the send path renders, so nothing here transforms the format. */

interface CreateTemplateInput {
  brandId: string;
  name: string;
  slug: string;
  subject: string;
  bodyHtml: string;
  isActive?: boolean;
}

export async function listTemplates(
  db: DbOrTx,
  opts: { brandId?: string; activeOnly?: boolean } = {},
) {
  const conds: SQL[] = [eq(emailTemplates.language, "en")];
  if (opts.brandId) conds.push(eq(emailTemplates.brandId, opts.brandId));
  if (opts.activeOnly) conds.push(eq(emailTemplates.isActive, true));
  return db
    .select()
    .from(emailTemplates)
    .where(and(...conds))
    .orderBy(asc(emailTemplates.slug));
}

/** Throws Postgres 23505 on a (brand, language, slug) collision; the caller turns that into a field error. */
export async function createTemplate(tx: DbOrTx, input: CreateTemplateInput) {
  const [row] = await tx
    .insert(emailTemplates)
    .values({
      id: newId("tpl"),
      brandId: input.brandId,
      language: "en",
      slug: input.slug,
      name: input.name,
      subject: input.subject,
      bodyHtml: sanitizeTemplateHtml(input.bodyHtml),
      isActive: input.isActive ?? true,
    })
    .returning();
  return row ?? null;
}

/**
 * Sent mail keeps its own rendered copy (`template_id` is ON DELETE SET NULL). Rules name templates by
 * slug, so a delete can silently stop those from sending: the UI warns first.
 */
export async function deleteTemplate(tx: DbOrTx, id: string) {
  const [row] = await tx
    .delete(emailTemplates)
    .where(eq(emailTemplates.id, id))
    .returning();
  return row ?? null;
}

interface UpdateTemplateInput {
  name?: string;
  subject?: string;
  bodyHtml?: string;
  isActive?: boolean;
}

/** Null if no template has that id. */
export async function updateTemplate(tx: DbOrTx, id: string, patch: UpdateTemplateInput) {
  const [row] = await tx
    .update(emailTemplates)
    .set({
      ...(patch.name !== undefined ? { name: patch.name } : {}),
      ...(patch.subject !== undefined ? { subject: patch.subject } : {}),
      ...(patch.bodyHtml !== undefined ? { bodyHtml: sanitizeTemplateHtml(patch.bodyHtml) } : {}),
      ...(patch.isActive !== undefined ? { isActive: patch.isActive } : {}),
    })
    .where(eq(emailTemplates.id, id))
    .returning();
  return row ?? null;
}
