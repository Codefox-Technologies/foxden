import { randomUUID } from "node:crypto";
import { sql } from "drizzle-orm";
import type { Database } from "@/lib/db/client";
import { aiSetup } from "./config";

/**
 * **Never Auto**, which replies without review and stays a manager's choice behind a passing evaluation
 * (`./policy.ts` `setAiPolicy`).
 * Only when `noPeopleYet` answered true before the first person was made, so an existing installation keeps
 * every mode it has.
 */

/** No person has an account yet: the installation is waiting for its first one. Asked before that account is made. */
export async function noPeopleYet(db: Database): Promise<boolean> {
  const rows = await db.execute(sql`select 1 from users where kind <> 'agent' limit 1`);
  return rows.length === 0;
}

/** The inboxes set to drafts now. Empty where Admin is not connected, or where every inbox already has a policy. */
export async function seedAutomaticDefaults(db: Database, env: Record<string, string | undefined> = process.env): Promise<string[]> {
  if (aiSetup(env).source !== "admin") return [];
  return db.transaction(async (transaction) => {
    const tx = transaction as unknown as Database;
    const made = await tx.execute(sql`
      insert into ai_policies (inbox_id, mode)
      select i.id, 'draft' from inboxes i where i.retired_at is null
      on conflict (inbox_id) do nothing
      returning inbox_id`);
    const inboxIds = made.map((row) => String(row.inbox_id));
    for (const inboxId of inboxIds) {
      await tx.execute(sql`insert into audit_events (id, inbox_id, actor_user_id, action, details)
        values (${randomUUID()}, ${inboxId}, null, 'assistance_mode_changed', ${JSON.stringify({ from: "off", to: "draft", firstSetup: true })}::jsonb)`);
    }
    return inboxIds;
  });
}
