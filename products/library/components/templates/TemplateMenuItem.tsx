import { getDb } from "@/lib/db/client";
import type { Viewer } from "@/lib/spaces/access";
import { templateScopeOf } from "@/lib/templates/mark";
import { TemplateMenuChoices } from "./TemplateMenuChoices";

/**
 * `canEdit` is never true on a mirrored page or one in the trash. lib/templates/mark.ts decides again on
 * the server.
 */
export async function TemplateMenuItem({ pageId, viewer, canEdit }: { pageId: string; viewer: Viewer; canEdit: boolean }) {
  if (!canEdit) return null;
  const scope = await templateScopeOf(getDb(), viewer, pageId);
  return <TemplateMenuChoices pageId={pageId} scope={scope} admin={viewer.role === "admin"} />;
}
