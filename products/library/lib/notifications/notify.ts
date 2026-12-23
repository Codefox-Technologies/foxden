/**
 * Where Library tells a person something, in the transaction of the write that causes it or in the
 * delivery lane's fan-out.
 * - Nobody is told about a page they cannot read or a room they can no longer see, nobody switched off is
 * told anything, nobody is told of their own act (`actorId`), and an agent has no inbox. Each is checked
 * here, at the moment of telling, never trusted from the caller.
 * - A colleague a page was shared with is checked against the share (`shareId`), not the page's space.
 * - A mention an AI made (`byAi`) is its own topic, `mention-ai`.
 * - A notice with a `groupKey` folds into the person's unread one with the same key; without one, each
 * call tells anew.
 */
import { and, eq, isNull } from "drizzle-orm";
import type { DbOrTx } from "@/lib/db/client";
import { pages, shares, users } from "@/lib/db/schema";
import { getPage } from "@/lib/pages/queries";
import { roomFor } from "@/lib/rooms/rooms";
import { liveShare } from "@/lib/shares/share";
import { connOf, inboxOn } from "./inbox";
import { toneOf, topicOf } from "./topics";

export interface Notice {
  organisationId: string;
  userId: string;
  kind: string;
  title: string;
  body?: string | null;
  href: string;
  actorName?: string | null;
  /** The page it is about, if any: the person must still be able to read it (or, with `shareId`, the share's page). */
  pageId?: string;
  /** In place of the page's space: it must still be live, made to them, and on `pageId` when that is given. */
  shareId?: string;
  /** The room it is about, if any: the person must still be able to see it. */
  roomId?: string;
  /** Who did it: they are never told about their own act. */
  actorId?: string;
  /** A mention made by an AI (an MCP write, or an agent): it follows the person's "mentions made by an AI" choice. */
  byAi?: boolean;
  /** Unread notices of one person with this key are one, counted, with the newest words. */
  groupKey?: string;
}

/**
 * Live, made to them, its page not in the trash, and on `pageId` when given. A share to someone else, or
 * to an address, is never theirs.
 */
async function shareReaches(db: DbOrTx, viewer: { id: string; organisationId: string }, shareId: string, pageId?: string): Promise<boolean> {
  const [row] = await db
    .select({ id: shares.id })
    .from(shares)
    .innerJoin(pages, and(eq(pages.organisationId, shares.organisationId), eq(pages.id, shares.pageId)))
    .where(
      and(
        eq(shares.id, shareId),
        eq(shares.organisationId, viewer.organisationId),
        eq(shares.kind, "member"),
        eq(shares.userId, viewer.id),
        liveShare(),
        isNull(pages.trashedAt),
        ...(pageId ? [eq(shares.pageId, pageId)] : []),
      ),
    );
  return !!row;
}

/** Tells each person what the notice says, where the rules let it; answers the ids of the notices written. */
export async function notify(tx: DbOrTx, notices: Notice[]): Promise<string[]> {
  const written: string[] = [];
  const inbox = inboxOn(tx);
  for (const n of notices) {
    if (n.actorId === n.userId) continue;
    const [user] = await tx.select().from(users).where(and(eq(users.organisationId, n.organisationId), eq(users.id, n.userId)));
    if (!user || user.deactivatedAt || user.kind !== "person") continue;
    const viewer = { id: user.id, organisationId: user.organisationId, role: user.role };
    if (n.shareId ? !(await shareReaches(tx, viewer, n.shareId, n.pageId)) : n.pageId && !(await getPage(tx, viewer, n.pageId))) continue;
    if (n.roomId && !(await roomFor(tx, viewer, n.roomId))) continue;
    const topic = topicOf(n.kind);
    const made = await inbox.notify(connOf(tx), {
      to: [user.id],
      topic: topic === "mention" && n.byAi ? "mention-ai" : topic,
      title: n.title.slice(0, 300),
      body: n.body ? n.body.slice(0, 2000) : null,
      href: n.href,
      actorName: n.actorName?.slice(0, 120) || null,
      tone: toneOf(n.kind),
      groupKey: n.groupKey ?? null,
    });
    written.push(...made.map((m) => m.id));
  }
  return written;
}
