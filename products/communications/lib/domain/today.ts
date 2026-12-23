import { sql } from "drizzle-orm";
import type { TodayAsk, TodayEntry } from "@codefox/shared/contracts/today.ts";
import { logAccessDecision } from "@codefox/shared/auth/grants.ts";
import { decideAccess } from "@/lib/access/feed";
import type { StaffUser } from "@/lib/auth/types";
import { type Database, getDatabase } from "@/lib/db/client";
import { listConversations } from "./staff";
import type { ConversationSummary } from "./types";

export async function repliesToday({ user }: TodayAsk, db: Database = getDatabase()): Promise<{ items: TodayEntry[] }> {
  const [person] = (await db.execute(sql`
    select id, email, name, role, status from users where id = ${user} and status = 'active' and kind = 'person' limit 1`)) as unknown as StaffUser[];
  if (!person || !logAccessDecision(person.id, await decideAccess(person.id))) return { items: [] };
  const waiting: ConversationSummary[] = [];
  for (let cursor: string | undefined; ; ) {
    const page = await listConversations(db, person, { assigned: "me", status: "unresolved", handledBy: "people", sort: "waiting", cursor });
    waiting.push(...page.items.filter((one) => one.waitingSince));
    // Longest waiting first, so what waits for nobody ends the list.
    if (!page.nextCursor || !page.items.at(-1)!.waitingSince) break;
    cursor = page.nextCursor;
  }
  return {
    items: waiting.map((one) => ({
      id: one.id, kind: "reply", title: `Reply to ${one.contactName}`, detail: one.subject || null,
      at: null, due: null, since: one.waitingSince!, href: `/inbox?conversation=${one.id}`,
    })),
  };
}
