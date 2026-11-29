/**
 * A visitor's own marks on a room's items: "Read" or "Continue", the old data room's
 * per-reader chips on its home, from their own visits through the ported `aggregate()` and `readerState()`.
 * Nobody else's reading is ever shown to a visitor.
 */
import { eq } from "drizzle-orm";
import type { DbOrTx } from "@/lib/db/client";
import { visitItems, visits } from "@/lib/db/schema";
import type { ItemView } from "@/lib/rooms/deliver";
import { aggregate, readerState, readMinutes } from "./aggregate";

export async function readerMarks(db: DbOrTx, inviteeId: string, views: readonly ItemView[]): Promise<Map<string, string>> {
  const rows = await db
    .select({ item: visitItems.itemKey, seconds: visitItems.seconds, depth: visitItems.maxDepth, lastAt: visitItems.lastAt })
    .from(visitItems)
    .innerJoin(visits, eq(visits.id, visitItems.visitId))
    .where(eq(visits.inviteeId, inviteeId));
  const mine = aggregate(rows.map((r) => ({ invitee_id: inviteeId, item: r.item, seconds: r.seconds, max_depth: r.depth, last_at: r.lastAt.getTime() })), []).get(inviteeId);
  const out = new Map<string, string>();
  if (!mine) return out;
  for (const view of views) {
    // A shut item was only looked at, as its title and what opens it: it is not "Read" until it opens (readiness L33).
    if (view.state === "locked" || (view.state === "open" && view.cut === "locked")) continue;
    const totals = mine.get(view.item.id);
    if (!totals || (!totals.seconds && !totals.depth)) continue;
    const words = view.state === "open" && view.page.kind === "doc" ? (view.version.markdown ?? "").split(/\s+/).filter(Boolean).length : 0;
    const state = readerState(totals, { readMinutes: words ? readMinutes(words) : null });
    out.set(view.item.id, state.state === "read" ? "Read" : "Continue");
  }
  return out;
}
