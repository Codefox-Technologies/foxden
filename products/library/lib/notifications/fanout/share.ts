/**
 * A page shared with a colleague, told to that colleague (design §9, audit C5):
 * `createShare` (lib/shares/write.ts) enqueues `library.deliver.notice.share` in its transaction, the
 * delivery lane hands its payload here, and this tells the colleague through `notify()`
 * (lib/notifications/notify.ts), which keeps each person's choices. "Ada shared Q4 pricing plan with you",
 * opening `/shared/<id>`, checked against the share and never the page's space (§8.4), so a share revoked
 * before it is read hides the entry. An outsider's share (an address, a link) tells no member.
 */
import { and, eq } from "drizzle-orm";
import { pages, shares, users } from "@/lib/db/schema";
import type { DeliveryContext } from "@/lib/outbox/jobs";
import { notify } from "../notify";
import { shareTitle } from "../words";

export async function fanOut(payload: Record<string, unknown>, { db }: DeliveryContext): Promise<void> {
  const organisationId = typeof payload.organisationId === "string" ? payload.organisationId : "";
  const shareId = typeof payload.shareId === "string" ? payload.shareId : "";
  const [row] = await db
    .select({ kind: shares.kind, userId: shares.userId, pageId: shares.pageId, by: shares.createdBy, title: pages.title, sharer: users.name })
    .from(shares)
    .innerJoin(pages, and(eq(pages.organisationId, shares.organisationId), eq(pages.id, shares.pageId)))
    .innerJoin(users, and(eq(users.organisationId, shares.organisationId), eq(users.id, shares.createdBy)))
    .where(and(eq(shares.organisationId, organisationId), eq(shares.id, shareId)));
  if (!row || row.kind !== "member" || !row.userId) return;
  await notify(db, [
    {
      organisationId,
      userId: row.userId,
      kind: "share.received",
      title: shareTitle(row.sharer, row.title),
      href: `/shared/${shareId}`,
      actorId: row.by,
      actorName: row.sharer,
      pageId: row.pageId,
      shareId,
      dedupeKey: `share.received:${shareId}`,
    },
  ]);
}
