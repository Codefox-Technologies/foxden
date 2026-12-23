/**
 * What one person may do on one page's live doc, decided on every (re)connection. A missing page, an
 * unreadable one and one that holds a file are the same `null`. `canEdit` is never true on a trashed page.
 * A mirrored page has no live doc, so no token: only its mirror writes it. The collab service decides
 * again (`liveRightOf`) as each connection joins and whenever database triggers announce an access change
 * on `ACCESS_CHANNEL`.
 */
import { and, eq, isNull } from "drizzle-orm";
import type { DbOrTx } from "@/lib/db/client";
import { docState, users } from "@/lib/db/schema";
import { getPage, type PageView } from "@/lib/pages/queries";
import { canEditPages, type Viewer } from "@/lib/spaces/access";
import { mintCollabToken } from "./token";

/** Whether the viewer may type into this page: the edit right, on a page that is not in the trash or a mirror. */
export function canEditLive(page: Pick<PageView, "trashedAt" | "space">): boolean {
  return !page.trashedAt && canEditPages(page.space);
}

/** The NOTIFY channel 0014's triggers announce access changes on; each payload is an organisation id. */
export const ACCESS_CHANNEL = "library_access";

/** What the viewer may do on the page's live doc, or null when they may not open it: the decision every token carries. */
async function liveRight(db: DbOrTx, viewer: Viewer, pageId: string): Promise<{ canEdit: boolean } | null> {
  const page = await getPage(db, viewer, pageId);
  if (!page || page.kind !== "doc" || page.space.kind === "mirrored") return null;
  return { canEdit: canEditLive(page) };
}

/** Null once deactivated. With it, the name their account has, which the service stamps on their presence. */
export async function liveRightOf(db: DbOrTx, userId: string, pageId: string): Promise<{ canEdit: boolean; name: string } | null> {
  const [viewer] = await db
    .select({ id: users.id, organisationId: users.organisationId, role: users.role, name: users.name })
    .from(users)
    .where(and(eq(users.id, userId), eq(users.kind, "person"), isNull(users.deactivatedAt)));
  const right = viewer ? await liveRight(db, viewer, pageId) : null;
  return right && { ...right, name: viewer!.name };
}

export async function collabTokenFor(db: DbOrTx, viewer: Viewer, pageId: string, secret?: string): Promise<string | null> {
  const right = await liveRight(db, viewer, pageId);
  if (!right) return null;
  const [state] = await db.select({ epoch: docState.epoch }).from(docState).where(eq(docState.pageId, pageId));
  return mintCollabToken({ userId: viewer.id, organisationId: viewer.organisationId, pageId, canEdit: right.canEdit, epoch: state?.epoch ?? 0 }, secret);
}
