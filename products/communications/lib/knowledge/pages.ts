import { randomUUID } from "node:crypto";
import { sql } from "drizzle-orm";
import { sessionDigest } from "@codefox/shared/auth/db-session.ts";
import { suiteLink } from "@codefox/shared/env/suite.ts";
import { filesLinkPurpose } from "@codefox/shared/storage/library-apps.ts";
import { suiteCall } from "@codefox/shared/suite/call.ts";
import { PAGE_ANSWER_MAX, PAGE_QUESTION_MAX, PAGE_TIMES_MAX, pageStart, pageTimes } from "@codefox/shared/suite/library-messages.ts";
import { findPages, libraryLink, readPage, type LibraryLink, type PageChoice, type PageReader, type Unanswered } from "@codefox/shared/suite/library-pages.ts";
import type { SuiteMessage } from "@codefox/shared/suite/message.ts";
import { decideAccess } from "@/lib/access/feed";
import type { StaffUser } from "@/lib/auth/types";
import { config } from "@/lib/config";
import type { Database } from "@/lib/db/client";
import { requireLiveActor } from "@/lib/domain/access";
import { notificationText, NOTIFICATION_TONES } from "@/lib/domain/notification-words";
import { conn, inbox } from "@/lib/domain/notifications";
import { getConversation } from "@/lib/domain/staff";
import { AppError } from "@/lib/errors";
import { staffToken } from "@/lib/http/auth";
import { getKnowledgeSource, HELD, importKnowledge } from "./service";
import type { KnowledgeAudience, KnowledgeSource } from "./types";

/**
 * Support answers from the company's own pages. A manager picks a page in Vulpes Library and its text becomes a
 * source's draft, published by a person as any other; when the page changes the managers hear, and one press reads it
 * again. When nothing covered a question and a person answered it, their answer is one press from being a page.
 *
 * - **A page's words are read only as the person at the screen** (`library-pages.ts`), so nobody brings in a page they
 *   may not open, and only a page Library lets other apps read (not one marked internal or confidential).
 * - **The worker asks for times alone** (`pageTimes`). Nothing a customer is told changes until a manager publishes.
 */
type Options = { fetchImpl?: typeof fetch };
const DOOR_MS = 10_000;

const link = (): LibraryLink | null => libraryLink(config(), process.env);

/** Library's door, and the one secret the two share: the one Support's files are kept there with. */
function libraryPeer(): { origin: string; secret: string } | null {
  const files = suiteLink(filesLinkPurpose("communications"), "communications", process.env, "library");
  return files?.origin ? { origin: files.origin, secret: files.secret } : null;
}
async function tell<Ask, Answer>(message: SuiteMessage<Ask, Answer>, data: Ask, opts: Options): Promise<Answer | null> {
  const peer = libraryPeer();
  if (!peer) return null;
  const said = await suiteCall(message, data, { from: "communications", to: "library", peer, timeoutMs: DOOR_MS, fetchImpl: opts.fetchImpl });
  return said.ok ? said.data : null;
}

/** Whether pages can be chosen here at all: Admin and Library are both connected. */
export const pagesLinked = (): boolean => !!link();

/** The manager asking, with Admin's proof they are at the screen: the suite session this browser signed in with. */
export async function pageReader(db: Database, request: Request, actor: StaffUser): Promise<PageReader> {
  const token = staffToken(request);
  const [row] = token ? await db.execute(sql`select codefox_sid from staff_sessions where token_digest = ${sessionDigest(token)} and revoked_at is null and expires_at > now()`) : [];
  return { id: actor.id, ...(row?.codefox_sid ? { presence: { kind: "session" as const, sid: String(row.codefox_sid) } } : {}) };
}

const forManagers = () => new AppError("forbidden", 403, "Only active managers can manage knowledge.");
const notLinked = () => new AppError("pages_not_linked", 409, "Documents is not connected here.");
const unanswered = (why: Unanswered) => why === "not_confirmed"
  ? new AppError("pages_not_confirmed", 409, "Documents could not tell that it is you. Sign in again with Foxden, then try again.")
  : new AppError("pages_unreachable", 502, "Documents did not answer. Try again in a moment.");

/** The pages this manager may bring in: by title, or the recent ones. */
export async function pagesToChoose(db: Database, actor: StaffUser, reader: PageReader, q: string, opts: Options = {}): Promise<PageChoice[]> {
  if ((await requireLiveActor(db, actor)).role !== "admin") throw forManagers();
  const library = link();
  if (!library) throw notLinked();
  const found = await findPages("communications", library, reader, q, opts);
  if ("unanswered" in found) throw unanswered(found.unanswered);
  return found.pages;
}

/** Reads a page as this manager and keeps its text as a draft: of a new source, or of the source it already is. */
export async function importPage(
  db: Database, actor: StaffUser, reader: PageReader,
  input: { inboxId: string; audience: KnowledgeAudience; pageId: string } | { sourceId: string; expectedRevision: number }, opts: Options = {},
): Promise<KnowledgeSource> {
  if ((await requireLiveActor(db, actor)).role !== "admin") throw forManagers();
  const library = link();
  if (!library) throw notLinked();
  const source = "sourceId" in input ? await getKnowledgeSource(db, actor, input.sourceId) : null;
  const pageId = "pageId" in input ? input.pageId : source?.page?.id;
  if (!pageId) throw new AppError("invalid_knowledge", 400, "This source is not a page in Documents.");
  const page = await readPage("communications", library, reader, `page/${pageId}`, opts);
  if (typeof page === "string") throw unanswered(page);
  if (!page) throw new AppError("page_not_given", 404, "You cannot open this page in Documents, or it is marked as one that stays inside the company.");
  // A source that stops half way would answer as if the rest did not exist.
  if (page.cut) throw new AppError("page_too_long", 400, "This page is too long to read whole. Split it in Documents, or add it as a file.");
  // An image stands in the text as one character.
  const lines = page.lines.map((line) => line.text.replaceAll("\uFFFC", "").trim()).filter(Boolean);
  // The title is not in a page's text, and is often the very question the page answers.
  const text = (lines[0] === page.title ? lines : [page.title, ...lines]).join("\n\n");
  if (!lines.length) throw new AppError("page_empty", 400, "This page has no words yet.");
  return importKnowledge(db, actor, {
    ...("sourceId" in input
      ? { sourceId: source!.id, expectedRevision: input.expectedRevision, inboxId: source!.inboxId, audience: source!.versions[0]!.audience }
      : { inboxId: input.inboxId, audience: input.audience }),
    title: page.title, filename: `${page.title.replace(/[\\/:*?"<>|]+/g, " ").trim() || "Page"}.txt`, mediaType: "text/plain", bytes: new TextEncoder().encode(text),
    page: { id: pageId, url: page.url, at: page.at },
  });
}

type Told = { source_id: string; title: string; told: "changed" | "gone" };

/** Asks Library when each source's page last changed, and tells the managers what has held for ten minutes. */
export async function checkKnowledgePages(db: Database, opts: Options = {}): Promise<number> {
  if (!libraryPeer()) return 0;
  const linked = (await db.execute(sql`select distinct page_id from knowledge_pages order by page_id`)).map((row) => String(row.page_id));
  for (let i = 0; i < linked.length; i += PAGE_TIMES_MAX) {
    const ids = linked.slice(i, i + PAGE_TIMES_MAX);
    const answer = await tell(pageTimes, { ids }, opts);
    // No answer says nothing about the pages.
    if (!answer) return 0;
    await db.execute(sql`
      update knowledge_pages p set
        gone_at = case when heard.at is null then coalesce(p.gone_at, now()) end,
        changed_at = case when heard.at is null then p.changed_at when heard.at > p.read_at then heard.at end,
        told = case when heard.at is null and p.told = 'gone' or heard.at > p.read_at and p.told = 'changed' then p.told end
      from (select a.id, t.at from json_array_elements_text(${JSON.stringify(ids)}::json) a(id)
        left join json_to_recordset(${JSON.stringify(answer.pages)}::json) t(id text, at timestamptz) on t.id = a.id) heard
      where p.page_id = heard.id`);
  }
  return db.transaction(async (transaction) => {
    const tx = transaction as unknown as Database;
    // Only a source customers or staff are answered from: a draft or a withdrawn one misleads nobody.
    const due = (await tx.execute(sql`
      with due as (
        select p.source_id, s.title, case when p.gone_at < ${HELD} then 'gone' else 'changed' end as told
        from knowledge_pages p join knowledge_sources s on s.id = p.source_id
        where (p.gone_at < ${HELD} or (p.gone_at is null and p.changed_at < ${HELD})) and p.told is null
          and exists (select 1 from knowledge_versions v where v.source_id = s.id and v.state = 'published')
        for update of p skip locked)
      update knowledge_pages p set told = due.told from due where p.source_id = due.source_id returning p.source_id, due.title, due.told`)) as unknown as Told[];
    if (!due.length) return 0;
    const managers = (await tx.execute(sql`select id::text as id from users where status = 'active' and kind = 'person' and role = 'admin'`)).map((row) => String(row.id));
    const allowed = await Promise.all(managers.map(async (id) => (await decideAccess(id)).allow));
    const to = managers.filter((_, i) => allowed[i]);
    for (const page of due) if (to.length) await inbox.notify(conn(tx), {
      to, topic: "knowledge_page",
      title: page.told === "changed" ? notificationText("knowledge_page", `"${page.title}"`) : `"${page.title}" is not given out by Documents any more`,
      body: page.told === "changed" ? "Support still answers from the text before the change. Read it again and publish it." : "Support still answers from its text. Withdraw it if it is no longer right.",
      href: `/knowledge?source=${page.source_id}`, actorName: null, tone: NOTIFICATION_TONES.knowledge_page, groupKey: `knowledge_page:${page.source_id}`,
    });
    return due.length;
  });
}

/**
 * What a conversation says about pages: `offer` when no approved source covered the question and a person then answered
 * it, so the answer is worth writing up; `page` once somebody began one, until it is a source Support answers from.
 */
export type ConversationPage = { offer: boolean; page: { id: string; title: string; url: string } | null };

export async function pageOf(db: Database, actor: StaffUser, conversationId: string): Promise<ConversationPage> {
  await getConversation(db, actor, conversationId);
  const [begun] = (await db.execute(sql`
    select c.page_id as id, c.title, c.url, exists (select 1 from knowledge_pages k where k.page_id = c.page_id) as used
    from conversation_pages c where c.conversation_id = ${conversationId}`)) as unknown as Array<{ id: string; title: string; url: string; used: boolean }>;
  if (begun) return { offer: false, page: begun.used ? null : { id: begun.id, title: begun.title, url: begun.url } };
  return { offer: !!libraryPeer() && !!(await answered(db, conversationId)), page: null };
}

/** The last question no source covered, and what a person wrote back before the customer wrote again. */
async function answered(db: Database, conversationId: string): Promise<{ question: string; answer: string } | null> {
  const [row] = (await db.execute(sql`
    with missed as (
      select created_at from ai_runs where conversation_id = ${conversationId} and kind = 'reply' and reason = 'missing_evidence' order by created_at desc limit 1
    ), question as (
      select m.body, m.created_at from messages m, missed where m.conversation_id = ${conversationId} and m.kind = 'incoming' and m.created_at <= missed.created_at order by m.created_at desc limit 1
    )
    select question.body as question, string_agg(m.body, E'\n\n' order by m.created_at) as answer
    from question, missed, messages m
    where m.conversation_id = ${conversationId} and m.kind = 'outgoing' and not m.agent_authored and m.author_user_id is not null and m.created_at > missed.created_at
      and not exists (select 1 from messages i where i.conversation_id = ${conversationId} and i.kind = 'incoming' and i.created_at > missed.created_at and i.created_at < m.created_at)
    group by question.body`)) as unknown as Array<{ question: string; answer: string }>;
  const question = row?.question.trim().slice(0, PAGE_QUESTION_MAX);
  const answer = row?.answer.trim().slice(0, PAGE_ANSWER_MAX);
  return question && answer ? { question, answer } : null;
}

/** Begins the page, in the person's own space in Documents: nobody else reads it until they say so there. */
export async function writeUp(db: Database, actor: StaffUser, conversationId: string, opts: Options = {}): Promise<{ title: string; url: string }> {
  const now = await pageOf(db, actor, conversationId);
  if (now.page) return now.page;
  const said = await answered(db, conversationId);
  if (!libraryPeer() || !said) throw new AppError("nothing_to_write_up", 409, "There is no answer here to write up yet.");
  const made = await tell(pageStart, { viewerEmail: actor.email, ...said, key: conversationId }, opts);
  if (!made) throw unanswered("no_answer");
  if (made.state === "no_access") throw new AppError("pages_no_access", 403, "You have no place in Documents yet. An Owner can give you one.");
  const { page } = made;
  if (!URL.canParse(page.url) || new URL(page.url).origin !== new URL(libraryPeer()!.origin).origin) throw unanswered("no_answer");
  await db.transaction(async (transaction) => {
    const tx = transaction as unknown as Database;
    const kept = await tx.execute(sql`insert into conversation_pages (conversation_id, page_id, title, url, made_by)
      values (${conversationId}, ${page.id}, ${page.title}, ${page.url}, ${actor.id}::uuid) on conflict do nothing returning page_id`);
    if (kept.length) await tx.execute(sql`insert into audit_events (id, conversation_id, actor_user_id, action, details)
      values (${randomUUID()}, ${conversationId}, ${actor.id}::uuid, 'page_begun', ${JSON.stringify({ pageId: page.id })}::jsonb)`);
  });
  return { title: page.title, url: page.url };
}
