import { getDb } from "@/lib/db/client";
import type { Viewer } from "@/lib/spaces/access";
import { templateScopeOf } from "@/lib/templates/mark";
import { TemplateMenuChoices } from "./TemplateMenuChoices";

/**
 * "Make a template" in a page's "More actions" menu (design §7.2): a template for its space (its editors)
 * or for the organisation (an admin), or an ordinary page again. Drawn inside the menu before Rename, as
 * menu items, only for someone with the edit right on a page not in the trash (`canEdit`, which is never
 * true on a mirrored page); lib/templates/mark.ts decides again on the server.
 */
export async function TemplateMenuItem({ pageId, viewer, canEdit }: { pageId: string; viewer: Viewer; canEdit: boolean }) {
  if (!canEdit) return null;
  const scope = await templateScopeOf(getDb(), viewer, pageId);
  return <TemplateMenuChoices pageId={pageId} scope={scope} admin={viewer.role === "admin"} />;
}
