import { randomUUID } from "node:crypto";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import {
  buildSuiteMaterialAnswer, buildSuiteMaterialFindAnswer, buildSuiteMintAnswer, parseSuiteMaterialRequest, parseSuiteMintRequest,
  presenceRequired, readGranted, STANDING_READ_REQUESTERS, type SuiteMintRefusal,
} from "@codefox/shared/contracts/suite-graph.ts";
import { answers } from "@codefox/shared/suite/door.ts";
import { pageStart, pageTimes } from "@codefox/shared/suite/library-messages.ts";
import { readTokensMint } from "@codefox/shared/suite/to-admin-messages.ts";
import { standInDoor } from "@codefox/shared/testing/suite-door.ts";
import { provisionUser } from "@/lib/auth/service";
import type { StaffUser } from "@/lib/auth/types";
import { createDatabase, type Database } from "@/lib/db/client";
import { conn, inbox } from "@/lib/domain/notifications";
import { getConversation, sendStaffMessage } from "@/lib/domain/staff";
import { sendVisitorMessage, startVisitorSession } from "@/lib/domain/visitor";
import { checkKnowledgePages, importPage, pageOf, pagesToChoose, writeUp } from "@/lib/knowledge/pages";
import { getKnowledgeSource, getKnowledgeVersion, importKnowledge, listKnowledge, publishKnowledge } from "@/lib/knowledge/service";
import { prepareTestDatabase, resetTestDatabase, TEST_DATABASE_URL } from "./helpers/database";

// The originals' store is Library too on a linked box; what is under test is the pages.
vi.mock("@/lib/storage", () => ({ putObject: async () => {}, getObject: async () => new Uint8Array(), deleteObject: async () => {} }));

/** Support answers from pages in Vulpes Library: read as the manager, watched by time alone, and begun from an answer. */
const GENERAL = "00000000-0000-4000-8000-000000000001";
const ADMIN = "https://admin.test.invalid";
const LIBRARY = "https://docs.test.invalid";
const SECRET = "culpeo-library-files-secret-0123456789abcdef";
const FEED = "culpeo-feed-secret-of-at-least-32-characters";
const TOKEN = "eyJhbGciOiJFZERTQSJ9.eyJhdWQiOiJsaWJyYXJ5In0.0123456789abcdef";
const PAGE = "pge_refunds";
const url = `${LIBRARY}/p/${PAGE}`;
let db: Database;
let close: () => Promise<void>;
let mia: StaffUser;
let ada: StaffUser;
let page: { at: string; lines: string[]; cut: boolean } | null;
let refused: SuiteMintRefusal | null;
let begun: Array<Record<string, unknown>>;
const here = () => ({ id: mia.id, presence: { kind: "session" as const, sid: "sid_0123456789abcdef" } });

beforeAll(async () => {
  Object.assign(process.env, {
    APP_SECRET: "a-communications-test-secret-long-enough", DATABASE_URL: TEST_DATABASE_URL, BASE_URL: "https://chat.example.test", ORG_NAME: "Example team",
    CODEFOX_AUTH_ORIGIN: ADMIN, CODEFOX_AUTH_FEED_SECRET: FEED, LIBRARY_ORIGIN: LIBRARY, LIBRARY_FILES_SECRET: SECRET,
  });
  await prepareTestDatabase();
  ({ db, close } = createDatabase(TEST_DATABASE_URL));
});
afterAll(async () => close());

const door = standInDoor("library", SECRET, [
  answers(pageTimes, ({ ids }) => ({ pages: page ? ids.map((id) => ({ id, at: page!.at })) : [] })),
  answers(pageStart, (ask) => { begun.push(ask); return ask.viewerEmail.startsWith("ada") ? { state: "made" as const, page: { id: "pge_new", title: ask.question, url: `${LIBRARY}/p/pge_new` } } : { state: "no_access" as const }; }),
]);
const json = (body: unknown) => new Response(JSON.stringify(body), { headers: { "content-type": "application/json" } });
const admin = standInDoor("management", FEED, [answers(readTokensMint, (ask) => {
  const parsed = parseSuiteMintRequest(ask);
  if (!parsed.ok) return new Response(null, { status: 502 });
  return buildSuiteMintAnswer(parsed.request, () => (refused ? { ok: false, refused } : { ok: true, token: TOKEN }));
})]);
/** Admin's door, Library's, and Library's read through the shared contract. */
const suite = (async (input: RequestInfo | URL, init?: RequestInit) => {
  const request = new Request(input, init);
  const { origin, pathname } = new URL(request.url);
  if (origin === ADMIN) return admin(request);
  if (pathname === "/api/suite/call") return door(request);
  const body: unknown = JSON.parse(await request.text());
  const parsed = parseSuiteMaterialRequest(body, "library");
  if (!parsed.ok) return new Response(null, { status: 400 });
  if (parsed.request.op === "find") return json(buildSuiteMaterialFindAnswer("library", parsed.request, page ? [{ ref: `page/${PAGE}`, title: "Refunds", detail: "Help", url, at: page.at }] : []));
  return json(buildSuiteMaterialAnswer(parsed.request, page && {
    ref: `page/${PAGE}`, kind: "page", title: "Refunds", at: page.at, url, summary: [], speakers: [], lines: page.lines.map((text, n) => ({ n: n + 1, text })), outside_words: false, cut: page.cut,
  }));
}) as typeof fetch;
const down = (async () => { throw new Error("connect ECONNREFUSED"); }) as typeof fetch;

const bring = (fetchImpl = suite) => importPage(db, mia, here(), { inboxId: GENERAL, audience: "external", pageId: PAGE }, { fetchImpl });
const publish = async (id: string) => {
  const source = await getKnowledgeSource(db, mia, id);
  return publishKnowledge(db, mia, { versionId: source.versions[0]!.id, expectedRevision: source.revision, effectiveFrom: "2026-01-01T00:00:00Z", effectiveUntil: null, supersedesVersionId: source.publishedVersion?.id ?? null });
};
const bell = async (who: StaffUser) => (await inbox.list(conn(db), who.id)).filter((n) => n.topic === "knowledge_page");
const state = async (id: string) => (await getKnowledgeSource(db, mia, id)).page!.state;

beforeEach(async () => {
  await resetTestDatabase();
  begun = [];
  refused = null;
  page = { at: "2026-12-01T09:00:00.000Z", lines: ["Within 30 days.", "\uFFFC"], cut: false };
  mia = await provisionUser(db, { email: "mia@example.test", password: "member-password-12", name: "Mia", role: "admin" });
  ada = await provisionUser(db, { email: "ada@example.test", password: "member-password-12", name: "Ada", role: "member" });
});

describe("a page as a source", () => {
  it("may be read only with the person there, and only from Library", () => {
    expect([readGranted("communications", "material", "library"), readGranted("communications", "material", "recall"), readGranted("communications", "may_see", "library")]).toEqual([true, false, false]);
    expect(presenceRequired("communications")).toBe(true);
    expect(STANDING_READ_REQUESTERS).not.toContain("communications");
  });

  it("is chosen by its title, kept as a draft in the page's words, and answers nobody until it is published", async () => {
    expect(await pagesToChoose(db, mia, here(), "ref", { fetchImpl: suite })).toEqual([{ ref: `page/${PAGE}`, title: "Refunds", detail: "Help" }]);
    const source = await bring();
    expect(source).toMatchObject({ title: "Refunds", publishedVersion: null, page: { id: PAGE, url, state: "current" }, versions: [{ state: "draft", audience: "external", filename: "Refunds.txt" }] });
    expect((await getKnowledgeVersion(db, mia, { versionId: source.versions[0]!.id })).chunks.map((c) => c.text)).toEqual(["Refunds\n\nWithin 30 days."]);
    expect((await listKnowledge(db, mia, {})).items[0]!.page).toMatchObject({ state: "current" });
    await expect(bring()).rejects.toMatchObject({ code: "page_is_a_source" });
  });

  it("is a manager's to bring in, never without them at the screen, and never by half", async () => {
    await expect(importPage(db, ada, { ...here(), id: ada.id }, { inboxId: GENERAL, audience: "external", pageId: PAGE }, { fetchImpl: suite })).rejects.toMatchObject({ code: "forbidden" });
    await expect(pagesToChoose(db, ada, here(), "", { fetchImpl: suite })).rejects.toMatchObject({ code: "forbidden" });
    await expect(importPage(db, mia, { id: mia.id }, { inboxId: GENERAL, audience: "external", pageId: PAGE }, { fetchImpl: suite })).rejects.toMatchObject({ code: "pages_not_confirmed" });
    await expect(bring(down)).rejects.toMatchObject({ code: "pages_unreachable" });
    page!.cut = true;
    await expect(bring()).rejects.toMatchObject({ code: "page_too_long" });
    page = null;
    await expect(bring()).rejects.toMatchObject({ code: "page_not_given" });
    page = { at: "2026-12-01T09:00:00.000Z", lines: ["Refunds"], cut: false };
    refused = "no_grant";
    await expect(bring()).rejects.toMatchObject({ code: "page_not_given" });
    expect((await listKnowledge(db, mia, {})).items).toEqual([]);
  });

  it("tells the managers once when the page changes, and one press reads it again", async () => {
    const { id } = await publish((await bring()).id);
    await checkKnowledgePages(db, { fetchImpl: suite });
    expect([await state(id), await bell(mia)]).toEqual(["current", []]);
    page = { at: new Date().toISOString(), lines: ["Within 14 days."], cut: false };
    // Still being written.
    await checkKnowledgePages(db, { fetchImpl: suite });
    expect([await state(id), await bell(mia)]).toEqual(["current", []]);
    page.at = "2026-12-02T09:00:00.000Z";
    await checkKnowledgePages(db, { fetchImpl: suite });
    await checkKnowledgePages(db, { fetchImpl: suite });
    expect(await state(id)).toBe("changed");
    expect(await bell(mia)).toMatchObject([{ title: '"Refunds" changed in Documents', href: `/knowledge?source=${id}` }]);
    expect(await bell(ada)).toEqual([]);
    const before = await getKnowledgeSource(db, mia, id);
    const again = await importPage(db, mia, here(), { sourceId: id, expectedRevision: before.revision }, { fetchImpl: suite });
    // The published text is what answers until a person publishes the new one.
    expect(again).toMatchObject({ page: { state: "current" }, publishedVersion: { number: 1 }, versions: [{ number: 2, state: "draft", audience: "external" }, { number: 1, state: "published" }] });
    await checkKnowledgePages(db, { fetchImpl: suite });
    expect(await bell(mia)).toHaveLength(1);
  });

  it("says when Library gives a page out no more, and takes silence for nothing", async () => {
    const { id } = await publish((await bring()).id);
    await checkKnowledgePages(db, { fetchImpl: down });
    page = null;
    await checkKnowledgePages(db, { fetchImpl: suite });
    // Not on the first miss: a file being scanned is away for a moment.
    expect([await state(id), await bell(mia)]).toEqual(["current", []]);
    await db.execute(sql`update knowledge_pages set gone_at = gone_at - interval '11 minutes'`);
    await checkKnowledgePages(db, { fetchImpl: suite });
    expect(await state(id)).toBe("gone");
    expect(await bell(mia)).toMatchObject([{ title: '"Refunds" is not given out by Documents any more' }]);
    expect((await getKnowledgeSource(db, mia, id)).publishedVersion).not.toBeNull();
    page = { at: "2026-12-01T09:00:00.000Z", lines: ["Refunds"], cut: false };
    await checkKnowledgePages(db, { fetchImpl: suite });
    expect(await state(id)).toBe("current");
  });

  it("is a page no more once a file takes its place", async () => {
    const source = await bring();
    const next = await importKnowledge(db, mia, { inboxId: GENERAL, sourceId: source.id, expectedRevision: source.revision, title: "Refunds", audience: "external", filename: "refunds.txt", mediaType: "text/plain", bytes: new TextEncoder().encode("Within 7 days.") });
    expect(next.page).toBeNull();
  });
});

describe("an answer worth a page", () => {
  let id: string;
  let token: string;
  const visitor = async (body: string) => { id = (await sendVisitorMessage(db, token, { body, requestId: randomUUID() })).id!; };
  const missed = () => db.execute(sql`insert into ai_runs (id, inbox_id, conversation_id, actor_user_id, request_id, kind, state, reason, conversation_version, policy_revision, knowledge_revision)
    values (${randomUUID()}, ${GENERAL}, ${id}, ${ada.id}, ${randomUUID()}, 'reply', 'needs_review', 'missing_evidence', 1, 1, 1)`);
  const reply = async (body: string, kind: "outgoing" | "note" = "outgoing") => sendStaffMessage(db, ada, id, { body, kind, requestId: randomUUID(), expectedVersion: (await getConversation(db, ada, id)).version });

  beforeEach(async () => {
    ({ token } = await startVisitorSession(db, { inboxSlug: "general", name: "Priya", email: "priya@quillbrook.example" }));
    await visitor("Do you ship to Norway?");
  });

  it("is offered only when no source covered the question and a person then answered it", async () => {
    await reply("Yes, in five days.");
    expect(await pageOf(db, ada, id)).toEqual({ offer: false, page: null });
    await missed();
    await reply("Ask Bea about this", "note");
    expect((await pageOf(db, ada, id)).offer).toBe(false);
    await expect(writeUp(db, ada, id, { fetchImpl: suite })).rejects.toMatchObject({ code: "nothing_to_write_up" });
    await reply("Yes, and it takes five days.");
    expect((await pageOf(db, ada, id)).offer).toBe(true);
  });

  it("begins the page as the person, in the two sides' own words, and stops asking once it is a source", async () => {
    await missed();
    await reply("Yes.");
    await reply("It takes five days.");
    await visitor("Thanks!");
    await reply("You are welcome.");
    await expect(writeUp(db, ada, id, { fetchImpl: down })).rejects.toMatchObject({ code: "pages_unreachable" });
    await expect(writeUp(db, mia, id, { fetchImpl: suite })).rejects.toMatchObject({ code: "pages_no_access" });
    begun = [];
    expect(await writeUp(db, ada, id, { fetchImpl: suite })).toMatchObject({ title: "Do you ship to Norway?", url: `${LIBRARY}/p/pge_new` });
    expect(begun).toEqual([{ viewerEmail: ada.email, question: "Do you ship to Norway?", answer: "Yes.\n\nIt takes five days.", key: id }]);
    await writeUp(db, ada, id, { fetchImpl: suite });
    expect(begun).toHaveLength(1);
    expect(await pageOf(db, ada, id)).toEqual({ offer: false, page: { id: "pge_new", title: "Do you ship to Norway?", url: `${LIBRARY}/p/pge_new` } });
    const source = await bring();
    await db.execute(sql`update knowledge_pages set page_id = 'pge_new' where source_id = ${source.id}`);
    expect(await pageOf(db, ada, id)).toEqual({ offer: false, page: null });
  });
});
