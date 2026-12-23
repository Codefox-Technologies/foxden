import { and, eq } from "drizzle-orm";
import { logAccessDecision } from "@codefox/shared/auth/grants.ts";
import { type TodayAsk, type TodayEntry, TODAY_MAX } from "@codefox/shared/contracts/today.ts";
import { decideAccess } from "@/lib/access/feed";
import { getDb } from "@/lib/db/client";
import { users } from "@/lib/db/schema";
import { countInbox, listInbox } from "./inbox";

/**
 * The longest waiting first. An item nobody was given stays in the Inbox, and so does one whose reply waits for a
 * manager. The words of a source whose terms keep them short stay in the Inbox too.
 */
export async function givenToday({ user }: TodayAsk): Promise<{ items: TodayEntry[]; left: number }> {
  const db = getDb();
  const [person] = await db.select().from(users).where(and(eq(users.id, user), eq(users.kind, "person"))).limit(1);
  if (!person || !logAccessDecision(person.id, await decideAccess(person.id))) return { items: [], left: 0 };
  const [{ rows }, total] = await Promise.all([listInbox(db, person, { assigned: "me", limit: TODAY_MAX }), countInbox(db, person, { assigned: "me" })]);
  return {
    items: rows.filter((one) => !one.replyWaiting).map((one) => ({
      id: one.id, kind: "mention", title: one.title, detail: (!one.termsBound && one.words) || null,
      at: null, due: null, since: (one.assignedAt ?? one.inboxAt ?? one.heardAt).toISOString(), href: `/inbox/${one.id}`,
    })),
    left: Math.max(0, total - rows.length),
  };
}
