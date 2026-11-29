/**
 * A person's inbox (design §9): what lib/notifications/notify.ts wrote for them, newest
 * first, read and cleared one at a time or all at once. §7.5 holds at reading as at writing: an entry about
 * a room they can no longer see is not shown, nor one about a page they can no longer read, nor one that
 * reached them through a share that is no longer live (0030's `page_id` and `share_id`). An entry kept only
 * for their digest (`in_inbox` false, 0033) is never listed, and every entry goes after
 * `LIBRARY_INBOX_RETENTION_DAYS` (./sweep.ts).
 */
import { createNotificationStore } from "@codefox/shared/notifications/store.ts";
import { and, eq, inArray, ne } from "drizzle-orm";
import type { DbOrTx } from "@/lib/db/client";
import { notifications, pageProposals, proposals } from "@/lib/db/schema";
import { getPage } from "@/lib/pages/queries";
import { roomFor } from "@/lib/rooms/rooms";
import type { Viewer } from "@/lib/spaces/access";
import { shareReaches } from "./notify";

export const INBOX_LIMIT = 100;

export interface InboxEntry {
  id: string;
  kind: string;
  title: string;
  body: string | null;
  href: string;
  actorName: string | null;
  context: string | null;
  readAt: string | null;
  createdAt: string;
}

/** The suite's notification store over Library's table, scoped to one organisation's inbox entries. */
const store = createNotificationStore({ table: notifications });
const inboxOf = (viewer: Viewer) => and(eq(notifications.organisationId, viewer.organisationId), eq(notifications.inInbox, true));

export async function listInbox(db: DbOrTx, viewer: Viewer, limit = INBOX_LIMIT): Promise<{ unread: number; entries: InboxEntry[] }> {
  const rows = await store.list(db, viewer.id, { limit, where: inboxOf(viewer) });
  const seen = new Map<string, boolean>();
  for (const roomId of new Set(rows.map((r) => r.roomId).filter((r): r is string => !!r))) seen.set(roomId, !!(await roomFor(db, viewer, roomId)));
  // A share is checked in place of the page's space, as notify() checked it.
  const reached = new Map<string, boolean>();
  for (const r of rows) {
    const key = r.shareId ? `share:${r.shareId}:${r.pageId ?? ""}` : r.pageId ? `page:${r.pageId}` : null;
    if (!key || reached.has(key)) continue;
    reached.set(key, r.shareId ? await shareReaches(db, viewer, r.shareId, r.pageId ?? undefined) : !!(await getPage(db, viewer, r.pageId!)));
  }
  const reaches = (r: (typeof rows)[number]) => (r.shareId ? reached.get(`share:${r.shareId}:${r.pageId ?? ""}`) : r.pageId ? reached.get(`page:${r.pageId}`) : true);
  const shown = rows.filter((r) => (!r.roomId || seen.get(r.roomId)) && reaches(r));
  // A suggestion that is decided (accepted, turned down, withdrawn or replaced) waits on nobody any more, so its notice is
  // read from then on (decided suggestions stayed unread in the bell and in its count).
  const asks = shown.filter((r) => !r.readAt && r.kind === "proposal.opened" && r.subject);
  if (asks.length) {
    const subjects = [...new Set(asks.map((r) => r.subject!))];
    const [doc, page] = await Promise.all([
      db.select({ id: proposals.id }).from(proposals).where(and(eq(proposals.organisationId, viewer.organisationId), inArray(proposals.id, subjects), ne(proposals.status, "open"))),
      db.select({ id: pageProposals.id }).from(pageProposals).where(and(eq(pageProposals.organisationId, viewer.organisationId), inArray(pageProposals.id, subjects), ne(pageProposals.status, "open"))),
    ]);
    const closed = new Set([...doc, ...page].map((r) => r.id));
    const decided = asks.filter((r) => closed.has(r.subject!));
    if (decided.length) {
      await markRead(db, viewer, decided.map((r) => r.id));
      const now = new Date();
      for (const r of decided) r.readAt = now;
    }
  }
  return {
    unread: shown.filter((r) => !r.readAt).length,
    entries: shown.map((r) => ({ id: r.id, kind: r.kind, title: r.title, body: r.body, href: r.href, actorName: r.actorName, context: r.context, readAt: r.readAt?.toISOString() ?? null, createdAt: r.createdAt.toISOString() })),
  };
}

/** Marks these (or all) read. */
export async function markRead(db: DbOrTx, viewer: Viewer, ids?: readonly string[]): Promise<void> {
  await store.markRead(db, viewer.id, ids, { where: inboxOf(viewer) });
}

/** Clears these (or all) from the inbox. */
export async function clearInbox(db: DbOrTx, viewer: Viewer, ids?: readonly string[]): Promise<void> {
  await store.clear(db, viewer.id, ids, { where: inboxOf(viewer) });
}

/** The ids a request names: a list of strings, or none for "all". */
export function idsOf(body: unknown): string[] | undefined | null {
  if (!body || typeof body !== "object" || !("ids" in body) || (body as { ids?: unknown }).ids === undefined) return undefined;
  const ids = (body as { ids: unknown }).ids;
  return Array.isArray(ids) && ids.length <= 500 && ids.every((i) => typeof i === "string" && i.length <= 40) ? (ids as string[]) : null;
}
