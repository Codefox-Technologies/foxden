import { randomUUID } from "node:crypto";
import { sql } from "drizzle-orm";
import { suiteLink } from "@codefox/shared/env/suite.ts";
import { filesLinkPurpose } from "@codefox/shared/storage/library-apps.ts";
import { DOOR_HOLDS_MAX, type DoorEnded, type DoorHolds, type DoorHoldsAnswer, type DoorOpen, type DoorOpenAnswer } from "@codefox/shared/suite/client-door-messages.ts";
import { config } from "@/lib/config";
import type { Database } from "@/lib/db/client";
import { DOOR_LINK_MS, signLink } from "@/lib/email/links";

/**
 * A client's conversations with support, for the client door Library keeps, and a question of theirs from there.
 * Library has seen a code reach the address. An address somebody typed into the chat is their word alone
 * (`email_verified` false), so such a conversation is not shown: it may be a stranger's. One begun from the door is by a
 * person whose address is known, and is. A conversation by email stays in their own mailbox, where it is answered.
 */

/** The one secret Library and this app share: the one its files are kept there with. */
export const libraryDoorSecret = (): string | null => suiteLink(filesLinkPurpose("communications"), "communications", process.env, "library")?.secret ?? null;

type Row = { id: string; slug: string; subject: string; status: string; contact_id: string };

const theirs = (email: string) => sql`
  from contacts ct
  join conversations c on c.contact_id = ct.id
  join inboxes i on i.id = c.inbox_id
  where ct.email = ${email} and ct.email_verified
    and exists (select 1 from channel_identities ci where ci.contact_id = ct.id and ci.inbox_id = c.inbox_id and ci.channel = 'web')
    and not exists (select 1 from channel_identities ci where ci.contact_id = ct.id and ci.inbox_id = c.inbox_id and ci.channel <> 'web')`;

/** Where a new question goes: the inbox they last wrote to, else the first one opened. A retired one takes none. */
async function inboxFor(db: Database, email: string): Promise<{ id: string; slug: string } | null> {
  const [row] = (await db.execute(sql`
    select n.id, n.slug from inboxes n where n.retired_at is null
    order by (select max(c.updated_at) ${theirs(email)} and i.id = n.id) desc nulls last, n.created_at, n.id limit 1`)) as unknown as Array<{ id: string; slug: string }>;
  return row ?? null;
}

const STATUS_WORDS: Record<string, string> = { open: "Open", waiting: "Waiting for your answer", resolved: "Closed" };

export async function heldForClient(db: Database, { email }: DoorHolds): Promise<DoorHoldsAnswer> {
  const [rows, inbox] = await Promise.all([
    db.execute(sql`select c.id, i.slug, c.subject, c.status, ct.id as contact_id ${theirs(email)} order by (c.status = 'resolved'), c.updated_at desc, c.id limit ${DOOR_HOLDS_MAX}`) as unknown as Promise<Row[]>,
    inboxFor(db, email),
  ]);
  const said = (row: Row) => ({ id: row.id, title: row.subject.replace(/\s+/g, " ").trim().slice(0, 200) || "Your question", detail: STATUS_WORDS[row.status] ?? null });
  return {
    waiting: rows.filter((r) => r.status === "waiting").map((r) => ({ ...said(r), detail: "Your question to support", act: "answer" as const })),
    shared: rows.filter((r) => r.status !== "waiting").map(said),
    asks: inbox !== null,
  };
}

function linkTo(slug: string, claims: { conversationId: string; contactId: string }): DoorOpenAnswer {
  const { BASE_URL, APP_SECRET } = config();
  const token = signLink(APP_SECRET, { purpose: "door", ...claims, expiresAt: Date.now() + DOOR_LINK_MS });
  return { state: "open", url: `${BASE_URL.replace(/\/$/, "")}/chat/${encodeURIComponent(slug)}/resume?t=${encodeURIComponent(token)}` };
}

export async function openForClient(db: Database, ask: DoorOpen): Promise<DoorOpenAnswer> {
  if (ask.what === "new") return askNew(db, ask);
  const [row] = (await db.execute(sql`select c.id, i.slug, ct.id as contact_id ${theirs(ask.email)} and c.id::text = ${ask.id} limit 1`)) as unknown as Row[];
  return row ? linkTo(row.slug, { conversationId: row.id, contactId: row.contact_id }) : { state: "gone" };
}

/** One contact for each address and inbox, however often they press it before writing anything. */
async function askNew(db: Database, { email, name }: DoorOpen): Promise<DoorOpenAnswer> {
  return db.transaction(async (transaction) => {
    const tx = transaction as unknown as Database;
    await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${`client-door:${email}`}, 0))`);
    const inbox = await inboxFor(tx, email);
    if (!inbox) return { state: "gone" };
    const [known] = await tx.execute(sql`
      select ct.id from contacts ct join channel_identities ci on ci.contact_id = ct.id and ci.inbox_id = ${inbox.id} and ci.channel = 'web'
      where ct.email = ${email} and ct.email_verified order by ct.created_at, ct.id limit 1`);
    if (known) return linkTo(inbox.slug, { conversationId: "", contactId: String(known.id) });
    const contactId = randomUUID();
    await tx.execute(sql`insert into contacts (id, name, email, email_verified) values (${contactId}, ${(name ?? email).slice(0, 200)}, ${email}, true)`);
    await tx.execute(sql`insert into channel_identities (id, inbox_id, contact_id, channel, external_id) values (${randomUUID()}, ${inbox.id}, ${contactId}, 'web', ${randomUUID()})`);
    return linkTo(inbox.slug, { conversationId: "", contactId });
  });
}

/** Shut out in Customers: every browser of theirs leaves the chat. Somebody still let in for another client comes back by the door. */
export async function endedAtDoor(db: Database, { email }: DoorEnded): Promise<{ ended: number }> {
  const gone = await db.execute(sql`
    update visitor_sessions vs set expires_at = now() from channel_identities ci join contacts ct on ct.id = ci.contact_id
    where ci.id = vs.channel_identity_id and ci.channel = 'web' and ct.email = ${email} and ct.email_verified and vs.expires_at > now() returning vs.id`);
  return { ended: gone.length };
}
