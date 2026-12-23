import { sql } from "drizzle-orm";
import type { Holdings } from "@codefox/shared/contracts/hand-over.ts";
import { removals } from "@/lib/access/feed";
import type { Database } from "@/lib/db/client";

export async function holdingsOf(db: Database, userId: string): Promise<Holdings | null> {
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(userId)) return null;
  const [who] = (await db.execute(sql`
    select u.status, (select count(*)::int from conversations c where c.assignee_id = u.id and c.status <> 'resolved') as open
      from users u where u.id = ${userId}::uuid limit 1`)) as unknown as { status: string; open: number }[];
  if (!who) return null;
  // Still on though Admin removed them: the last person who can manage Culpeo, whom the fold keeps.
  const kept = who.status === "active" && ((await removals().catch(() => null))?.has(userId) ?? false);
  return {
    person: who.status !== "active" ? "off" : kept ? "kept" : "on",
    holdings: [{ kind: "conversations", count: who.open, private: 0, left: "not_moved_here" }],
  };
}
