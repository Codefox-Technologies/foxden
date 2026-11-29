import { and, asc, eq, type SQL } from "drizzle-orm";
import sanitizeHtml from "sanitize-html";
import { newId } from "@/common/ids";
import type { DbOrTx } from "@/db/client";
import { emailTemplates } from "@/db/schema";

/**
 * Sanitize a template body on **write** so a stored body can never carry active
 * content. Templates are editable via all-user surfaces (the Settings UI and the
 * `create_template`/`update_template` MCP tools), and the body is later injected
 * into a live `contentEditable` in the editor — a stored `<img onerror=…>` would
 * otherwise run in the viewer's (possibly owner's) session. We only need the
 * formatting the editor produces (bold / italic / lists / links), so allow that
 * tiny tag set and drop everything else (scripts, event handlers, img, style, …).
 * `{{var}}` placeholders are plain text and survive untouched.
 */
export function sanitizeTemplateHtml(html: string): string {
  return sanitizeHtml(html, {
    allowedTags: ["p", "br", "b", "strong", "i", "em", "u", "ul", "ol", "li", "a", "span"],
    allowedAttributes: { a: ["href", "target", "rel"] },
    allowedSchemes: ["http", "https", "mailto"],
  });
}

/**
 * Template CRUD used by the Settings → Templates tab, the compose-surface
 * picker, and (as thin adapters) the Fennec MCP tools. Single-language:
 * every template is English. Bodies are HTML — the exact string the send
 * path (`queueTemplateEmail` → `renderHtmlTemplate`) renders into outbound
 * mail, so nothing here transforms the format.
 */

interface CreateTemplateInput {
  brandId: string;
  name: string;
  slug: string;
  subject: string;
  bodyHtml: string;
  isActive?: boolean;
}

/** All English templates for the tab / picker, ordered by slug. */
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

/**
 * Insert a new English template. Throws Postgres 23505 on a
 * (brand, language, slug) collision — the caller turns that into a
 * friendly field error.
 */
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
 * Delete a template by id. Sent-mail history is unaffected —
 * `email_messages.template_id` is ON DELETE SET NULL and keeps its own
 * rendered copy. Sequences/rules reference templates by *slug*, so a
 * delete can silently stop those from sending: the UI warns before firing.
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

/** Patch a template by id (only the fields you pass). Returns the row, or null
 *  if no template has that id. Body stays HTML — the format the send path renders. */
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
