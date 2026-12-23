import { retryDelayMs, type RetryPolicy } from "@codefox/shared/jobs/retry.ts";
import { sql } from "drizzle-orm";
import { decideAccess } from "@/lib/access/feed";
import { fennecPeer } from "@/lib/config";
import type { Database } from "@/lib/db/client";
import { fennecOwnerOf } from "@/lib/fennec";
import { notify } from "./notifications";

/**
 * The worker asks Fennec, not the visitor's request, so a slow or absent Fennec costs the visitor nothing.
 * Told at most once per conversation, ever, and only somebody who could have opened it anyway: an active person here,
 * let in by Admin, who may see its inbox.
 */

/** Something to look up: called when a conversation starts and when its visitor gives another email. */
export async function noteOwnerLookup(tx: Database, conversationId: string): Promise<void> {
  if (!fennecPeer()) return;
  await tx.execute(sql`
    insert into owner_lookups (conversation_id)
    select c.id from conversations c join contacts ct on ct.id = c.contact_id where c.id = ${conversationId} and ct.email is not null
    on conflict (conversation_id) do update set asked_at = now(), attempts = 0, next_attempt_at = now() where owner_lookups.told_at is null`);
}

const RETRY: RetryPolicy = { baseMs: 15_000, capMs: 30 * 60_000, jitter: 0.2 };
/** Past a day the news is old: the conversation is let go. */
const GIVE_UP_MS = 24 * 60 * 60_000;

type Due = { conversation_id: string; email: string | null; attempts: number; age_ms: number };

/** Ask Fennec about the conversations that are due, and tell their owners. Returns how many were settled. */
export async function processOwnerLookups(db: Database, opts: { fetchImpl?: typeof fetch } = {}): Promise<number> {
  if (!fennecPeer()) return 0;
  // Claimed for a minute, so two workers never ask about one, and a worker that dies leaves it to the next.
  const due = (await db.execute(sql`
    update owner_lookups l set attempts = l.attempts + 1, next_attempt_at = now() + interval '1 minute'
    from conversations c join contacts ct on ct.id = c.contact_id
    where c.id = l.conversation_id and l.conversation_id in (
      select conversation_id from owner_lookups where next_attempt_at <= now() order by next_attempt_at limit 10 for update skip locked)
    returning l.conversation_id, ct.email, l.attempts, extract(epoch from (now() - l.asked_at)) * 1000 as age_ms`)) as unknown as Due[];
  let settled = 0;
  for (const row of due) {
    const owner = row.email ? await fennecOwnerOf(row.email, opts) : null;
    if (owner === "unreachable" && Number(row.age_ms) < GIVE_UP_MS) {
      const wait = Math.round(retryDelayMs(RETRY, Number(row.attempts)) / 1000);
      await db.execute(sql`update owner_lookups set next_attempt_at = now() + ${`${wait} seconds`}::interval where conversation_id = ${row.conversation_id} and attempts = ${row.attempts}`);
      continue;
    }
    await settle(db, row, owner === "unreachable" ? null : owner);
    settled++;
  }
  return settled;
}

async function settle(db: Database, row: Due, owner: { email: string; client: string | null } | null): Promise<void> {
  await db.transaction(async (transaction) => {
    const tx = transaction as unknown as Database;
    // The conversation first, as a visitor's message takes it: both write its notices.
    await tx.execute(sql`select 1 from conversations where id = ${row.conversation_id} for update`);
    const [now] = (await tx.execute(sql`
      select l.told_at, ct.email, c.assignee_id::text as assignee from owner_lookups l
      join conversations c on c.id = l.conversation_id join contacts ct on ct.id = c.contact_id
      where l.conversation_id = ${row.conversation_id} for update of l`)) as unknown as Array<{ told_at: Date | null; email: string | null; assignee: string | null }>;
    // Told by another worker, or the visitor corrected the email meanwhile: that row is due again by itself.
    if (!now || now.told_at || now.email !== row.email) return;
    const user = owner ? await hearsOfIt(tx, owner.email, now.assignee) : null;
    if (owner && user) {
      await notify(tx, {
        kind: "client_conversation",
        conversationId: row.conversation_id,
        // The email is the visitor's word, so this never says the client wrote.
        actorName: owner.client ? `Somebody giving ${owner.client}'s email` : "Somebody giving the email of a client of yours",
        body: (inboxName) => `In ${inboxName}. Nobody has checked that it is really them. You look after them in Fennec.`,
        to: [user],
      });
    }
    await tx.execute(sql`update owner_lookups set next_attempt_at = null, told_at = ${user ? sql`now()` : sql`null`} where conversation_id = ${row.conversation_id}`);
  });
}

/** The owner's id here, unless they hold the conversation already; `notify` then keeps it to people who may see the inbox. */
async function hearsOfIt(tx: Database, email: string, assignee: string | null): Promise<string | null> {
  const [user] = (await tx.execute(sql`
    select id::text as id from users where lower(email) = ${email.toLowerCase()} and status = 'active' and kind = 'person' limit 1`)) as unknown as Array<{ id: string }>;
  return user && user.id !== assignee && (await decideAccess(user.id)).allow ? user.id : null;
}
