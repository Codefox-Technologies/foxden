/**
 * The app's side of the collab token (lib/collab/token.ts): what one person may do on one page's live
 * doc, decided the way the page view decides it. `/api/collab/token` answers with this on every
 * (re)connection the page's provider makes, so a token is never older than two minutes and always
 * carries the page's current epoch and the person's current right.
 *
 * - Only a doc page the viewer can read (`getPage`, through `readableSpace`): a missing page, an
 *   unreadable one and one that holds a file are the same `null` (§7.5).
 * - `canEdit` is the edit right in the page's space, and never on a trashed page, which is read only.
 * - A mirrored page (§5.7) has no live doc at all, so no token: it is read from its latest version,
 *   which only its mirror writes, and a session on it could only ever cut a version of its own.
 * - `epoch` is `doc_state.epoch` as stored now (0 before the page's first live session).
 *
 * The collab service makes the same decision again (`liveRightOf`) as each connection joins, and for
 * every open connection whenever access changes: 0014's triggers announce every change to who may
 * read or edit a page (a membership, a space's visibility or kind, a person's role or deactivation,
 * a page moved, trashed or removed) on `ACCESS_CHANNEL`, at commit, with the organisation's id.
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
export async function liveRight(db: DbOrTx, viewer: Viewer, pageId: string): Promise<{ canEdit: boolean } | null> {
  const page = await getPage(db, viewer, pageId);
  if (!page || page.kind !== "doc" || page.space.kind === "mirrored") return null;
  return { canEdit: canEditLive(page) };
}

/**
 * `liveRight` for a person as they stand now, by id (the collab service has no session to ask): null
 * once deactivated. With it, the name their account has, which the service stamps on their presence.
 */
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
