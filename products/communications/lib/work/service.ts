import { randomUUID } from "node:crypto";
import { sql } from "drizzle-orm";
import { suiteCall } from "@codefox/shared/suite/call.ts";
import { answers, type SuiteDoorOptions } from "@codefox/shared/suite/door.ts";
import type { SuiteMessage } from "@codefox/shared/suite/message.ts";
import { WORK_ITEMS_MAX, workFinished, workMake, workPlaces, workRead, type WorkItem, type WorkPlaces } from "@codefox/shared/suite/work-messages.ts";
import type { StaffUser } from "@/lib/auth/types";
import { config, sechuraPeer } from "@/lib/config";
import { getDatabase, type Database } from "@/lib/db/client";
import { notify } from "@/lib/domain/notifications";
import { getConversation } from "@/lib/domain/staff";
import { AppError } from "@/lib/errors";
import { fennecViewFor } from "@/lib/fennec";
import { conversationLink } from "@/lib/slack/render";

/**
 * A conversation becomes work (`@codefox/shared/suite/work-messages.ts`). A person makes an item on a board in Sechura
 * from the conversation; the conversation then says where it stands, read as whoever is looking; and when it is
 * finished, whoever holds the conversation hears, with the reply to the customer one press from written. Nothing goes
 * to the customer by itself.
 *
 * What is kept here is the item's id, the title its maker typed and its address, so a conversation says what became of
 * it with Sechura off too. The stage, the people and the day are Sechura's, asked each time and never kept.
 */
export type ConversationWork = {
  id: string;
  title: string;
  url: string;
  done: boolean;
  /** Finished, and nobody has written to the customer since. */
  tell: boolean;
  /** As Sechura has it now; null when it did not answer, or this person may not open it. */
  now: Pick<WorkItem, "stage" | "due" | "people"> | null;
};
export type ConversationWorkView = { linked: boolean; items: ConversationWork[] };
type Options = { fetchImpl?: typeof fetch };

const READ_MS = 3_000;
const MAKE_MS = 10_000;

async function ask<Ask, Answer>(message: SuiteMessage<Ask, Answer>, data: Ask, timeoutMs: number, opts: Options): Promise<Answer | null> {
  const peer = sechuraPeer();
  if (!peer) return null;
  const said = await suiteCall(message, data, { from: "communications", to: "sechura", peer, timeoutMs, fetchImpl: opts.fetchImpl });
  return said.ok ? said.data : null;
}

/** An address drawn as a link is only ever one on the Sechura this instance knows. */
function onSechura(url: string): boolean {
  const peer = sechuraPeer();
  return !!peer && URL.canParse(url) && new URL(url).origin === new URL(peer.origin).origin;
}

type Row = { id: string; item_id: string; title: string; url: string; done: boolean; tell: boolean };

export async function workOf(db: Database, actor: StaffUser, conversationId: string, opts: Options = {}): Promise<ConversationWorkView> {
  await getConversation(db, actor, conversationId);
  const rows = (await db.execute(sql`
    select id, item_id, title, url, done_at is not null as done, (done_at is not null and told_at is null) as tell
    from conversation_work where conversation_id = ${conversationId} order by made_at desc, id limit ${WORK_ITEMS_MAX}`)) as unknown as Row[];
  const read = rows.length ? await ask(workRead, { viewerEmail: actor.email, ids: rows.map((row) => row.item_id) }, READ_MS, opts) : null;
  const live = new Map(read?.state === "found" ? read.items.map((item) => [item.id, item]) : []);
  return {
    linked: !!sechuraPeer(),
    items: rows.map((row) => {
      const now = live.get(row.item_id);
      return {
        id: row.id, title: row.title, url: row.url, done: row.done, tell: row.tell,
        now: now ? { stage: now.stage, due: now.due, people: now.people } : null,
      };
    }),
  };
}

const unreachable = () => new AppError("work_unreachable", 502, "Work did not answer. Try again in a moment.");
const noPlace = () => new AppError("work_no_access", 403, "You have no place in Work yet. An Owner can give you one.");

/** The boards this person may put it on, the client's own first. */
export async function placesForWork(db: Database, actor: StaffUser, conversationId: string, opts: Options = {}): Promise<Extract<WorkPlaces, { state: "found" }>> {
  const conversation = await getConversation(db, actor, conversationId);
  const email = conversation.contactEmail;
  // The client's board is found by their company too: most clients have no contact of their own in Sechura.
  const known = email ? await fennecViewFor(db, actor, conversationId, opts) : null;
  const companyIds = known?.state === "known" ? [...new Set(known.matches.flatMap((match) => match.companyId ?? []))] : [];
  const answer = await ask(workPlaces, { viewerEmail: actor.email, client: { emails: email ? [email] : [], companyIds } }, READ_MS, opts);
  if (!answer) throw unreachable();
  if (answer.state === "no_access") throw noPlace();
  return answer;
}

export async function makeWorkFrom(
  db: Database, actor: StaffUser, conversationId: string,
  input: { id: string; boardId: string; title: string; details: string }, opts: Options = {},
): Promise<{ url: string }> {
  await getConversation(db, actor, conversationId);
  const answer = await ask(workMake, {
    viewerEmail: actor.email, boardId: input.boardId, title: input.title, details: input.details, key: input.id,
    source: { id: conversationId, url: conversationLink(config().BASE_URL, conversationId) },
  }, MAKE_MS, opts);
  // A press that got no answer may have made it: the same id asked again finds it, and never makes a second.
  if (!answer || (answer.state === "made" && !onSechura(answer.item.url))) throw unreachable();
  if (answer.state === "no_access") throw noPlace();
  if (answer.state === "board_gone") throw new AppError("work_board_gone", 409, "That board does not take this. Choose another.");
  const { item } = answer;
  await db.transaction(async (transaction) => {
    const tx = transaction as unknown as Database;
    const made = await tx.execute(sql`
      insert into conversation_work (id, conversation_id, item_id, title, url, made_by)
      values (${input.id}::uuid, ${conversationId}, ${item.id}, ${input.title}, ${item.url}, ${actor.id}::uuid) on conflict do nothing returning id`);
    if (made.length) await tx.execute(sql`
      insert into audit_events (id, conversation_id, actor_user_id, action, details)
      values (${randomUUID()}, ${conversationId}, ${actor.id}::uuid, 'work_made', ${JSON.stringify({ itemId: item.id })}::jsonb)`);
  });
  return { url: item.url };
}

/** A person's word that the customer knows already, without a reply from here. */
export async function markTold(db: Database, actor: StaffUser, conversationId: string, workId: string): Promise<void> {
  await getConversation(db, actor, conversationId);
  await db.execute(sql`update conversation_work set told_at = now() where id = ${workId}::uuid and conversation_id = ${conversationId} and done_at is not null and told_at is null`);
}

/** Sechura says an item is finished, or that it no longer is. */
export async function noteWorkFinished(db: Database, input: { sourceId: string; itemId: string; done: boolean }): Promise<{ state: "noted" | "unknown" }> {
  return db.transaction(async (transaction) => {
    const tx = transaction as unknown as Database;
    const [row] = (await tx.execute(sql`
      select w.id, w.title, w.done_at is not null as done, w.made_by::text as made_by, c.assignee_id::text as assignee, ct.name as contact
      from conversation_work w join conversations c on c.id = w.conversation_id join contacts ct on ct.id = c.contact_id
      where w.conversation_id::text = ${input.sourceId} and w.item_id = ${input.itemId} for update of w`)) as unknown as
      Array<{ id: string; title: string; done: boolean; made_by: string | null; assignee: string | null; contact: string }>;
    if (!row) return { state: "unknown" };
    if (row.done === input.done) return { state: "noted" };
    await tx.execute(sql`update conversation_work set done_at = ${input.done ? sql`now()` : sql`null`}, told_at = null where id = ${row.id}`);
    // Whoever holds the conversation tells the customer; else whoever made the item.
    const hears = row.assignee ?? row.made_by;
    if (input.done) await notify(tx, {
      kind: "work_finished", conversationId: input.sourceId, actorName: `"${row.title}"`,
      body: (inboxName) => `In ${inboxName}. ${row.contact} has not been told yet.`,
      to: hears ? [hears] : "holder",
    });
    return { state: "noted" };
  });
}

/** What Culpeo hears from the other apps through its suite door, and the secret it shares with each. */
export const workPeers: Pick<SuiteDoorOptions, "secretOf" | "answers"> = {
  secretOf: (from) => (from === "sechura" ? config().CULPEO_SECHURA_SECRET : null),
  answers: [answers(workFinished, (said) => noteWorkFinished(getDatabase(), said))],
};
