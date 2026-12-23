/**
 * Must be called beside every write that puts a version in front of someone outside, or by which a person
 * names one. The space is the page's own, which a room drawing on it may not share.
 */
import { and, eq } from "drizzle-orm";
import type { DbOrTx } from "@/lib/db/client";
import { pages } from "@/lib/db/schema";
import { suiteEventsConfig } from "./config";
import { emitSuiteEvent } from "./emit";

export async function emitSignedOff(
  tx: DbOrTx,
  at: { organisationId: string; pageId: string; version: number; how: "room" | "share" | "outside" | "named"; roomId?: string | null },
): Promise<void> {
  if (!suiteEventsConfig()) return;
  const [page] = await tx.select({ spaceId: pages.spaceId }).from(pages).where(and(eq(pages.organisationId, at.organisationId), eq(pages.id, at.pageId)));
  if (!page) return;
  await emitSuiteEvent(tx, {
    organisationId: at.organisationId,
    type: "library.version.signed_off",
    subject: { pageId: at.pageId, spaceId: page.spaceId },
    data: { version: at.version, how: at.how, roomId: at.roomId ?? null },
  });
}
