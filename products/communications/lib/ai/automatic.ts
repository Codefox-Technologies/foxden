import { randomUUID } from "node:crypto";
import { sql } from "drizzle-orm";
import type { Database } from "@/lib/db/client";
import { aiSetup } from "./config";

/**
 * What a NEW installation starts with, so that it works with the rest of the suite by itself (product owner,
 * "I want the default to be automatic across the suite so that everything feels seamlessly connected").
 *
 * Where Codefox Admin is connected (`aiSetup`: the feed's address and secret), every inbox the installation has at
 * first setup starts in **Drafts for human review**: a person in the inbox can ask for a suggested reply or a summary,
 * the conversation and the inbox's approved sources go to the model Codefox Admin chose, and a person reads and sends
 * every reply. **Never Auto**: Auto replies to a visitor without review, and stays a manager's choice behind a passing
 * evaluation and a ticked box (`./policy.ts` `setAiPolicy`).
 *
 * - **Only at first setup.** `seedAutomaticDefaults` is called by the two ways a first person arrives (`npm run
 *   provision-user` and the first sign-in with Codefox), and only when `noPeopleYet` answered true before that person
 *   was made. Each inbox's choice is its own `ai_policies` row, exactly as a manager's save leaves it. The reader's
 *   answer for an inbox with no row is still off (`./policy.ts` `policyRow`), and no migration writes any of this, so
 *   an installation that exists keeps every mode it has. An inbox added later starts off, as before.
 * - **Not connected, nothing is written**, and AI settings says AI runs through Codefox Admin. Connected with no model
 *   chosen in Admin yet, the inbox keeps the mode and every screen says drafts are unavailable and why.
 * - **Audited as the system's**: `assistance_mode_changed` with no actor and `firstSetup: true`.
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
