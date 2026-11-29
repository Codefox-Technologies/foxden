import { and, desc, eq } from "drizzle-orm";
import type { DbOrTx } from "@/lib/db/client";
import { versions } from "@/lib/db/schema";
import { getPage } from "@/lib/pages/queries";
import { canEditPages, type Viewer } from "@/lib/spaces/access";
import { templatesFor } from "./list";

export type TemplateText = { ok: true; markdown: string } | { ok: false; message: string };

/**
 * A template's text, for starting an empty page from it in the editor (the page's starter, components/pages/
 * PageStarter.tsx). Only a template this page's space offers its people ("New from template" lists the same ones,
 * `templatesFor`), only its text (a template that is a folder, a file or an interactive page starts a page through
 * New page), and only to a person who may edit the page. A template holding a flagged credential is refused, as a
 * copy of it is (lib/templates/copy.ts).
 */
export async function templateText(db: DbOrTx, viewer: Viewer, pageId: string, templateId: string): Promise<TemplateText> {
  const page = await getPage(db, viewer, pageId);
  if (!page || page.trashedAt || page.kind !== "doc" || page.space.kind === "mirrored" || !canEditPages(page.space)) return { ok: false, message: "There is no page with that id that you can edit." };
  const offered = await templatesFor(db, viewer, page.spaceId);
  const template = [...(offered?.own ?? []), ...(offered?.organisation ?? [])].find((t) => t.id === templateId && t.kind === "doc");
  if (!template) return { ok: false, message: "That template does not exist, or this space does not offer it." };
  const [latest] = await db
    .select({ markdown: versions.markdown, flagged: versions.credentialFlagged })
    .from(versions)
    .where(and(eq(versions.organisationId, viewer.organisationId), eq(versions.pageId, templateId)))
    .orderBy(desc(versions.number))
    .limit(1);
  if (latest?.flagged) return { ok: false, message: "That template holds what looks like a credential, so it is not copied." };
  return { ok: true, markdown: latest?.markdown ?? "" };
}
