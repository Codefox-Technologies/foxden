import { createHash } from "node:crypto";
import { and, desc, eq, inArray } from "drizzle-orm";
import { afterAll, describe, expect, it, vi } from "vitest";
import { fakeGateway } from "@/lib/ask/test-gateway";
import { parseEnv } from "@/lib/config/env";
import { getDb } from "@/lib/db/client";
import { brainCallPages, brainCalls, brainRuns, brainSpaceSettings, jobOutbox, organisations, pageProposals, pages, proposalChanges, proposals, shares, spaceMembers, spaces, spaceTypes, untrustedSources, users, versions } from "@/lib/db/schema";
import { newId } from "@/lib/ids";
import { call as mcp, ctxOf } from "@/lib/mcp/test-calls";
import { decideChanges } from "@/lib/proposals/accept";
import { acceptPageProposal, declinePageProposal, proposeNewPage } from "@/lib/proposals/new-page";
import { proposeEdit } from "@/lib/proposals/write";
import { seedDocPage } from "@/lib/test/factories";
import { createSessionHooks } from "@/lib/write/session";
import { type } from "@/lib/write/test-fixtures";
import { writePage } from "@/lib/write/write";
import { briefSpace } from "../brief/write";
import { brainIdentity, setBrainIdentity } from "../identity";
import { forgetCall } from "../listen/forget";
import { callKey } from "../listen/render";
import { setOrgBrain } from "../settings";
import { assembleOverview, isPlan } from "./assemble";
import { markUntrusted } from "@/lib/write/untrusted";
import { askForPage, FIRST_CHARS, keepPage, PAGE_DAILY_MS, PAGE_FIRST_TOKENS, PAGE_FLOOR_MS, PAGE_JOB, PAGE_MAX_TOKENS, PAGE_ORG_HOURLY, queuePage, sweepOrder, sweepPages, UNMARKED_NOTE, type PageDeps } from "./keep";
import { OVERVIEW_KEY } from "./key";

// AI on through Foxden Admin for the MCP tool's own check (env() is read once); each run here talks to a stand-in
// gateway, never a model.
const KEYS = vi.hoisted(() => {
  process.env.CODEFOX_AUTH_ORIGIN = "http://admin.overview.test";
  process.env.CODEFOX_AUTH_FEED_SECRET = "library-overview-feed-secret-0123456789";
  return ["CODEFOX_AUTH_ORIGIN", "CODEFOX_AUTH_FEED_SECRET"];
});
afterAll(() => {
  for (const k of KEYS) delete process.env[k];
});

/**
 * Overview pages (H6): one page per space for one outside party, kept by the brain from the space's own pages. The
 * facts without AI; the first write; a later source that disagrees, proposed, and a person's line left alone; a
 * confidential page never copied; a forgotten call's lines, proposals and the briefing lines resting on them gone; an
 * upgraded install untouched; a refresh that queues and answers without a model call; and each of the review's
 * fixes, named "(review n)". Fennec's deal and Admin's gateway are stand-ins here.
 */

const db = () => getDb();
const STANDALONE = parseEnv({ DATABASE_URL: process.env.DATABASE_URL ?? "postgres://x/library_test", BASE_URL: "http://127.0.0.1:3480", APP_SECRET: "a-secret-of-at-least-thirty-two-characters" });
const allow = async () => ({ allow: true, wouldDeny: false, reason: null });
const NOW = new Date("2026-11-10T09:00:00.000Z");
const DEAL = { id: "deal_h6northwind", title: "Renewal", status: "open" as const, stage: "Proposal sent", url: "https://fennec.example/deals/1", company: { id: "cmp_northwind", name: "Northwind" }, owner: null, contacts: [], documents: [] };
let dealReads = 0;
const readDeal = async () => {
  dealReads++;
  return { ok: true as const, answer: { found: true as const, deal: DEAL } };
};

async function doc(org: string, author: string, spaceId: string, title: string, markdown: string, key?: string) {
  const pageId = newId("pge");
  await db().insert(pages).values({ id: pageId, organisationId: org, spaceId, sortKey: `a${pageId.slice(-6)}`, kind: "doc", title, key: key ?? null });
  const r = await writePage({ actor: { id: author, kind: "person" }, organisationId: org, pageId, baseVersion: null, markdown, channel: "import", idempotencyKey: newId("job") });
  if (!r.ok) throw new Error(r.message);
  return pageId;
}

/** A call filed in the space, as the listener records it (B2): its page, its row and where it was placed. */
async function filedCall(org: string, author: string, spaceId: string, meetingId: string, title: string, at: string, body: string) {
  const pageId = await doc(org, author, spaceId, title, body, callKey(meetingId));
  const hash = createHash("sha256").update(meetingId).digest("hex");
  await db().insert(brainCalls).values({ organisationId: org, meetingId, status: "placed", payload: { title, startedAt: at, durationSec: 1800, sourceUrl: null, attendees: [], summary: null, notes: null }, contentHash: hash, emittedAt: new Date(at) });
  await db().insert(brainCallPages).values({ organisationId: org, meetingId, spaceId, companyId: "cmp_northwind", dealId: DEAL.id, pageId, filedVersion: 1, filedHash: hash });
  return pageId;
}

/** Sent at the test's clock, `NOW`: the overview prints a send's day from `created_at`, which would otherwise be the database's. */
async function shareByEmail(org: string, author: string, pageId: string) {
  const [v1] = await db().select({ id: versions.id }).from(versions).where(eq(versions.pageId, pageId));
  await db().insert(shares).values({ id: newId("shr"), organisationId: org, pageId, kind: "email", versionId: v1!.id, email: "ana@northwind.example", verify: true, tokenHash: createHash("sha256").update(newId("shr")).digest("hex"), createdBy: author, createdAt: NOW });
}

/**
 * Northwind, a client space of a fresh install: a call; the proposal (keyed) and a price list (no key), each sent by
 * email; a confidential page; a person's page.
 */
async function world(opts: { reach?: "write" | "suggest" } = {}) {
  const s = await seedDocPage();
  const org = s.organisationId;
  const admin = { id: s.userId, organisationId: org, role: "admin" as const };
  const [ctype] = await db().select({ id: spaceTypes.id }).from(spaceTypes).where(and(eq(spaceTypes.organisationId, org), eq(spaceTypes.key, "clients")));
  if (opts.reach) await db().update(spaceTypes).set({ agents: opts.reach }).where(eq(spaceTypes.id, ctype!.id));
  const client = newId("spc");
  await db().insert(spaces).values({ id: client, organisationId: org, kind: "shared", typeId: ctype!.id, slug: `northwind-${client.slice(4).toLowerCase()}`, name: "Northwind", visibility: "org", createdBy: s.userId, createdChannel: "editor", linkedRecordId: "cmp_northwind" });
  await db().insert(spaceMembers).values({ organisationId: org, spaceId: client, userId: s.userId, spaceRight: "manage" });
  const call = await filedCall(org, s.userId, client, "m_h6one", "Weekly sync, 3 Nov 2026", "2026-11-03T10:00:00.000Z", "Call on 3 Nov 2026.\n\nAna Lopez decides. She asked: can the start move to January? And: can we pay quarterly?\n");
  const deck = await doc(org, s.userId, client, "The proposal", "# The proposal\n\nTwelve weeks for one fee of 30,000.\n", "proposal");
  await shareByEmail(org, s.userId, deck);
  const prices = await doc(org, s.userId, client, "Price list", "Day rates.");
  await shareByEmail(org, s.userId, prices);
  const secret = await doc(org, s.userId, client, "Board notes", "SECRET-MARGIN-NOTE: we would go as low as 20,000.");
  await db().update(pages).set({ confidential: true }).where(eq(pages.id, secret));
  const ana = await doc(org, s.userId, client, "Ana Lopez", "Their CFO.");
  const identity = await brainIdentity(db(), org, { env: STANDALONE, decide: allow });
  if (!identity.ok) throw new Error("no identity");
  return { ...s, org, admin, client, call, deck, prices, secret, ana, identity };
}

type World = Awaited<ReturnType<typeof world>>;
const deps = (over: Partial<PageDeps> = {}): PageDeps => ({ env: STANDALONE, decide: allow, now: NOW, readDeal, ...over });
const gwDeps = (gw: ReturnType<typeof fakeGateway>, over: Partial<PageDeps> = {}) => deps({ env: gw.env(), fetchImpl: gw.fetchImpl, ...over });
const overview = async (spaceId: string) => (await db().select().from(pages).where(and(eq(pages.spaceId, spaceId), eq(pages.key, OVERVIEW_KEY))))[0];
const latest = async (pageId: string) => (await db().select().from(versions).where(eq(versions.pageId, pageId)).orderBy(desc(versions.number)).limit(1))[0]!;
const later = (floors: number) => new Date(NOW.getTime() + PAGE_FLOOR_MS * floors);

const firstReply = (w: World) => ({
  stands: [
    { text: "They want to start in January, and the proposal went to them by email.", pages: [w.call, w.deck] },
    { text: "Uncited.", pages: [] },
    { text: "Drawn from the board notes.", pages: [w.secret] },
  ],
  people: [{ name: "Ana Lopez", role: "decides", text: "their CFO", pages: [w.call], replaces: "" }],
  asked: [
    { text: "can the start move to January?", pages: [w.call], replaces: "" },
    { text: "Can you halve the fee?", pages: [w.call], replaces: "" },
  ],
  proposed: [{ text: "Twelve weeks for one fee of 30,000.", pages: [w.deck], replaces: "" }],
  open: [],
});
const first = async (w: World) => {
  const gw = fakeGateway(() => ({ reply: firstReply(w) }));
  const done = await keepPage(db(), { organisationId: w.org, spaceId: w.client, slot: "t:1" }, gwDeps(gw));
  return { done, gw, page: (await overview(w.client))! };
};
const pageIdsSent = (gw: ReturnType<typeof fakeGateway>, n = 0) => [...gw.calls[n]!.user.matchAll(/<page id="([^"]+)"/g)].map((m) => m[1]);
const untrustedVersions = async (pageId: string) =>
  new Set((await db().select({ versionId: untrustedSources.versionId }).from(untrustedSources).innerJoin(versions, eq(versions.id, untrustedSources.versionId)).where(eq(versions.pageId, pageId))).map((r) => r.versionId));

describe("an overview's facts, without AI", () => {
  it("are the calls, the keyed pages' sends and the deal, each citing a version every reader reads; nothing of a confidential page or of an unkeyed page's sends (review 3, 7)", async () => {
    const w = await world();
    dealReads = 0;
    const f = (await assembleOverview(db(), w.identity.viewer, w.client, { now: NOW, readDeal }))!;
    // The price list was emailed too, but it has no key: its sends are its editors' (page_history), never this page's.
    expect(f.timeline.map((t) => [t.what, t.how ?? null, t.cite.pageId, t.cite.version])).toEqual([
      ["sent", "email", w.deck, 1],
      ["call", null, w.call, 1],
    ]);
    expect(f.sources.map((s) => [s.pageId, s.sent])).toEqual([
      [w.call, false],
      [w.deck, true],
      [w.ana, false],
      [w.prices, false],
    ]);
    // The deal by id only, and Fennec not asked, until an admin chooses to show its stage.
    expect([f.dealId, f.stage, dealReads]).toEqual([DEAL.id, null, 0]);
    expect((await assembleOverview(db(), w.identity.viewer, w.client, { now: NOW, readDeal, showStage: true }))!.stage).toEqual({ deal: { id: DEAL.id, title: "Renewal" }, stage: "Proposal sent", status: "open" });
    expect(f.heldBack).toBe(1);
    expect(JSON.stringify(f)).not.toMatch(/Board notes|SECRET/);
  });
});

describe("the brain's overview page", () => {
  it("is written the first time from the sources, every claim cited, nothing from a confidential page, marked internal and as outside text", async () => {
    const w = await world();
    dealReads = 0;
    const { done, gw, page } = await first(w);
    expect(done).toMatchObject({ status: "kept", ai: "written", proposalId: null });
    expect(page).toMatchObject({ audience: "internal", parentId: null, title: "Northwind overview" });
    const md = (await latest(page.id)).markdown!;
    // The deal is linked and nothing of it said (review 7): Fennec was not asked.
    expect(md).toContain(`- The deal in Fennec: [[fennec:deal/${DEAL.id}]] (checked 10 Nov 2026)`);
    expect(md).not.toContain("Proposal sent");
    expect(dealReads).toBe(0);
    // Each claim ends with its numbered sources, each number a link to the exact version; Sources lists them once.
    expect(md).toContain(`- They want to start in January, and the proposal went to them by email. [\\[1\\]](/p/${w.call}/cited?v=1)[\\[2\\]](/p/${w.deck}/cited?v=1)\n`);
    expect(md).toContain(`- Decides: [[Ana Lopez]]; their CFO [\\[1\\]](/p/${w.call}/cited?v=1)\n`);
    expect(md).toContain(`- "can the start move to January?" [\\[1\\]](/p/${w.call}/cited?v=1)\n`);
    expect(md).toContain(`- [1] [Weekly sync, 3 Nov 2026, v1](/p/${w.call}/cited?v=1): the call of 3 Nov 2026\n`);
    expect(md).toMatch(new RegExp(`^- \\[2\\] \\[The proposal, v1\\]\\(/p/${w.deck}/cited\\?v=1\\): sent `, "m"));
    // The day is said once, in the status line (and on Fennec's own line): no claim, timeline or source line repeats it.
    expect(md.match(/checked \d/g)).toHaveLength(2);
    expect(md).toContain("\nKept by the brain, last checked 10 Nov 2026.\n");
    expect(md).not.toContain("halve");
    expect(md).toContain(`[The proposal, v1](/p/${w.deck}/cited?v=1) sent by email`);
    expect(md).not.toMatch(/Uncited|board notes|SECRET|20,000|Price list, v1\]\([^)]*\) sent/i);
    // The model was never sent the confidential page; its facts are the door's typed records, quoted (review 12).
    expect(gw.calls).toHaveLength(1);
    const user = gw.calls[0]!.user;
    expect(user).not.toContain("SECRET");
    expect(pageIdsSent(gw)).toEqual([w.call, w.deck, w.ana, w.prices]);
    // The send is stamped with the real clock, not NOW: the day is whatever day the test runs on.
    expect(user).toMatch(new RegExp(`<fact kind="sent" day="\\d{1,2} \\w{3} \\d{4}" page="${w.deck}" title="The proposal" version="1" how="email"/>`));
    expect(user).toContain(`<fact kind="call" day="3 Nov 2026" page="${w.call}" title="Weekly sync, 3 Nov 2026" version="1"/>`);
    expect(user).not.toMatch(/kind="sent"[^>]*Price list|kind="stage"/);
    expect(gw.calls[0]!.externalUserId).toBe(w.identity.userId);
    expect((await untrustedVersions(page.id)).has((await latest(page.id)).id)).toBe(true);
    const [run] = await db().select().from(brainRuns).where(eq(brainRuns.id, done.status === "kept" ? done.runId : ""));
    expect(run).toMatchObject({ status: "done", capability: "page", aiCalls: 1, made: 1 });
  });

  it("afterwards proposes what a newer source changes, never touches a person's line (a line from a version a person shared counts as theirs), and forgetting a call drops its text from every proposal (review 1, 4, 11)", async () => {
    const w = await world();
    const { page } = await first(w);
    const v1 = await latest(page.id);
    const ana = v1.markdown!.split("\n").find((l) => l.startsWith("- Decides: [[Ana Lopez]]"))!;
    // A person adds a line to People linking the first call; then a version written by a person and the brain's agent
    // together (as a live session's cut is) adds a line to "Where it stands": a person's line, never the brain's to remove.
    const bo = `- Decides: Bo Chen, who told me he signs; see [the sync](/p/${w.call}/cited?v=1).`;
    const shared = "- They also want a weekly report, said on the phone.";
    expect((await writePage({ actor: { id: w.userId, kind: "person" }, organisationId: w.org, pageId: page.id, baseVersion: v1.number, markdown: v1.markdown!.replace(ana, `${ana}\n${bo}`), channel: "import", idempotencyKey: newId("job") })).ok).toBe(true);
    const v2 = await latest(page.id);
    const withShared = v2.markdown!.replace("## People", `${shared}\n\n## People`);
    expect((await writePage({ actor: { id: w.userId, kind: "person" }, coAuthorIds: [w.identity.userId], organisationId: w.org, pageId: page.id, baseVersion: v2.number, markdown: withShared, channel: "import", idempotencyKey: newId("job") })).ok).toBe(true);
    const call2 = await filedCall(w.org, w.userId, w.client, "m_h6two", "Kick-off, 9 Nov 2026", "2026-11-09T10:00:00.000Z", "Cy Grant is their new CFO, and decides. Dee Park champions it.\n");
    const gw = fakeGateway(() => ({
      reply: {
        stands: [{ text: "Cy Grant now decides for them.", pages: [call2] }],
        people: [
          { name: "Cy Grant", role: "decides", text: "their new CFO", pages: [call2], replaces: ana.slice(2) },
          { name: "Dee Park", role: "champions", text: "", pages: [call2], replaces: bo },
        ],
        asked: [],
        proposed: [],
        open: [{ text: "Whether Cy has seen the proposal.", pages: [call2, w.deck], replaces: "" }],
      },
    }));
    const done = await keepPage(db(), { organisationId: w.org, spaceId: w.client, slot: "t:2" }, gwDeps(gw, { now: later(2) }));
    expect(done).toMatchObject({ status: "kept", ai: "written" });
    expect(pageIdsSent(gw)[0]).toBe(page.id);
    const now = (await latest(page.id)).markdown!;
    expect(now).toContain("- Cy Grant now decides for them. [\\[");
    expect(now).not.toContain("They want to start in January");
    expect(now).toContain(shared);
    expect(now).toContain(ana);
    expect(now).toContain(bo);
    expect(now).not.toContain("Whether Cy has seen the proposal.");
    const [p2] = await db().select().from(proposals).where(and(eq(proposals.pageId, page.id), eq(proposals.status, "open")));
    expect(p2).toMatchObject({ proposerId: w.identity.userId, id: done.status === "kept" ? done.proposalId : "" });
    expect(p2!.markdown).not.toContain(ana);
    expect(p2!.markdown).toContain("- Decides: Cy Grant; their new CFO [\\[");
    expect(p2!.markdown).toContain(bo);
    expect(p2!.markdown).toContain(shared);
    expect(p2!.markdown).toContain("- Champions: Dee Park [\\[");

    // A third run proposes something only ever proposed, quoted from the first call: the newer proposal is filed, the
    // older one withdrawn with its text; then a person turns the newer one down, which keeps its text for review.
    const gw3 = fakeGateway(() => ({ reply: { stands: [{ text: "Cy Grant now decides for them.", pages: [call2] }], people: [], asked: [{ text: "can we pay quarterly?", pages: [w.call], replaces: "" }], proposed: [], open: [] } }));
    const third = await keepPage(db(), { organisationId: w.org, spaceId: w.client, slot: "t:3" }, gwDeps(gw3, { now: later(4) }));
    expect(third).toMatchObject({ status: "kept", ai: "written" });
    const p3 = third.status === "kept" ? third.proposalId! : "";
    expect((await db().select().from(proposals).where(eq(proposals.id, p2!.id)))[0]).toMatchObject({ status: "withdrawn", markdown: null });
    expect(await db().select({ t: proposalChanges.proposedMarkdown }).from(proposalChanges).where(eq(proposalChanges.proposalId, p2!.id))).toEqual(expect.not.arrayContaining([expect.objectContaining({ t: expect.any(String) })]));
    expect((await db().select().from(proposals).where(eq(proposals.id, p3)))[0]!.markdown).toContain("pay quarterly");
    expect(await decideChanges({ actor: { id: w.userId, kind: "person" }, organisationId: w.org, proposalId: p3, all: "reject" })).toMatchObject({ ok: true, status: "rejected" });
    // Every version the brain wrote alone is marked as outside text (review 11).
    const all = await db().select({ id: versions.id, authors: versions.authorIds }).from(versions).where(eq(versions.pageId, page.id));
    const marked = await untrustedVersions(page.id);
    for (const v of all.filter((x) => x.authors.every((a) => a === w.identity.userId))) expect(marked.has(v.id)).toBe(true);

    // Forgetting the first call takes every line the brain wrote that cites it, and the text of every proposal of the
    // brain's there that cites it, whatever its state; a person's lines stay, even one linking the call.
    const forgot = await forgetCall(db(), w.org, "m_h6one", new Date().toISOString());
    expect(forgot.purged).toBeGreaterThan(0);
    const after = (await latest(page.id)).markdown!;
    expect(after).toContain(bo);
    expect(after.split("\n").filter((l) => l.includes(`/p/${w.call}`))).toEqual([bo]);
    expect(after).not.toContain("[[Ana Lopez]]");
    const left = await db().select({ id: proposals.id, markdown: proposals.markdown }).from(proposals).where(eq(proposals.pageId, page.id));
    expect(left.map((p) => p.markdown).filter((m) => m && m.includes(`/p/${w.call}`))).toEqual([]);
    const changes = await db().select({ base: proposalChanges.baseMarkdown, proposed: proposalChanges.proposedMarkdown }).from(proposalChanges).where(inArray(proposalChanges.proposalId, left.map((p) => p.id)));
    expect(JSON.stringify(changes)).not.toContain(`/p/${w.call}`);
    expect(JSON.stringify(changes)).not.toContain("pay quarterly");
    expect(JSON.stringify(left)).not.toContain("pay quarterly");
  });

  it("marks a clash's version and files its proposal on it, and a run taken over after its model call does not ask again (review 5)", async () => {
    const w = await world();
    const { page } = await first(w);
    const v1 = await latest(page.id);
    // A person is changing the very line the brain rewrites, in the live editor.
    const hooks = createSessionHooks();
    await hooks.open(page.id);
    const stands = v1.markdown!.split("\n").find((l) => l.startsWith("- They want to start in January"))!;
    expect(await type({ organisationId: w.org, pageId: page.id }, v1.markdown!.replace(stands, "- They want to start in March, Ana said."), w.userId)).toMatchObject({ ok: true });
    const call2 = await filedCall(w.org, w.userId, w.client, "m_h6clash", "Kick-off, 9 Nov 2026", "2026-11-09T10:00:00.000Z", "Cy Grant decides now.\n");
    const reply = { stands: [{ text: "Cy Grant decides now.", pages: [call2] }], people: [{ name: "Cy Grant", role: "decides", text: "", pages: [call2], replaces: "" }], asked: [], proposed: [], open: [] };
    const gw = fakeGateway(() => ({ reply }));
    const done = await keepPage(db(), { organisationId: w.org, spaceId: w.client, slot: "c:1" }, gwDeps(gw, { now: later(2) }));
    expect(done).toMatchObject({ status: "kept", ai: "written", kept: "person-edited" });
    const v2 = await latest(page.id);
    expect(v2.number).toBe(v1.number + 1);
    expect((await untrustedVersions(page.id)).has(v2.id)).toBe(true);
    const [p] = await db().select().from(proposals).where(and(eq(proposals.pageId, page.id), eq(proposals.status, "open")));
    expect(p).toMatchObject({ baseVersion: v2.number, proposerId: w.identity.userId });
    expect(p!.markdown).toContain("- Decides: Cy Grant [\\[");
    expect((await db().select().from(brainRuns).where(eq(brainRuns.id, done.status === "kept" ? done.runId : "")))[0]).toMatchObject({ status: "done" });

    // A run whose process died after its model call is taken over under the same slot: the model is not asked again.
    const gw2 = fakeGateway(() => ({ reply }));
    const again = await keepPage(db(), { organisationId: w.org, spaceId: w.client, slot: "c:2" }, gwDeps(gw2, { now: later(4) }));
    expect(gw2.calls).toHaveLength(1);
    await db().update(brainRuns).set({ status: "failed" }).where(eq(brainRuns.id, again.status === "kept" ? again.runId : ""));
    const retried = await keepPage(db(), { organisationId: w.org, spaceId: w.client, slot: "c:2" }, gwDeps(gw2, { now: later(4) }));
    expect(retried).toMatchObject({ status: "kept", ai: "stopped", reason: "asked-before" });
    expect(gw2.calls).toHaveLength(1);
  });

  it("is where the briefing's what to cover starts, never resting on it alone, and loses a point resting on an overview line a forgotten call took (review 2)", async () => {
    const w = await world();
    const { page } = await first(w);
    const gw = fakeGateway(() => ({ reply: { points: [{ text: "Only the overview says it.", pages: [page.id] }, { text: "Ask Ana about January.", pages: [page.id, w.deck] }] } }));
    const brief = await briefSpace(db(), { organisationId: w.org, spaceId: w.client, meeting: null, slot: "b:1" }, { env: gw.env(), fetchImpl: gw.fetchImpl, decide: allow, now: NOW });
    expect(brief).toMatchObject({ status: "made", cover: "written" });
    expect(pageIdsSent(gw)[0]).toBe(page.id);
    const briefingId = brief.status === "made" ? brief.pageId! : "";
    const b = (await latest(briefingId)).markdown!;
    expect(b).not.toContain("Only the overview says it.");
    expect(b).toContain(`- Ask Ana about January. ([Northwind overview, v1](/p/${page.id}/cited?v=1); [The proposal, v1](/p/${w.deck}/cited?v=1))`);
    // Forgetting the call takes the overview's lines that cited it from version 1, and so the briefing's point on it.
    await forgetCall(db(), w.org, "m_h6one", new Date().toISOString());
    expect((await latest(briefingId)).markdown).not.toContain("Ask Ana about January.");
  });

  it("is internal however it came to be: a page no one marked, and a proposed page a person accepted (review 6)", async () => {
    const w = await world();
    const { page } = await first(w);
    await db().update(pages).set({ audience: null }).where(eq(pages.id, page.id));
    await keepPage(db(), { organisationId: w.org, spaceId: w.client, slot: "m:2" }, gwDeps(fakeGateway(() => ({ reply: firstReply(w) })), { now: later(2) }));
    expect((await overview(w.client))!.audience).toBe("internal");

    const s = await world({ reach: "suggest" });
    const made = await keepPage(db(), { organisationId: s.org, spaceId: s.client, slot: "m:1" }, gwDeps(fakeGateway(() => ({ reply: firstReply(s) }))));
    expect(made).toMatchObject({ status: "kept", pageId: null, pageProposalId: expect.any(String) });
    const accepted = await acceptPageProposal({ viewer: s.admin, proposalId: made.status === "kept" ? made.pageProposalId! : "" });
    expect(accepted).toMatchObject({ ok: true, status: "accepted" });
    const acceptedPage = (await overview(s.client))!;
    expect(acceptedPage.audience).toBe("internal");
    expect((await untrustedVersions(acceptedPage.id)).has((await latest(acceptedPage.id)).id)).toBe(true);
  });

  it("writes the deal's stage only where a manager chose to, on screen or over MCP as themselves, told who reads it (review 7; 17 Nov 2026)", async () => {
    const w = await world();
    const chosen = await mcp(ctxOf({ id: w.userId, organisationId: w.org, role: "admin" }), "set_brain", { capability: "page", options: { showStage: true }, idempotency_key: newId("job") });
    expect(chosen.data.reads).toEqual([expect.stringMatching(/including people Fennec would not show the deal to/)]);
    const gw = fakeGateway(() => ({ reply: firstReply(w) }));
    await keepPage(db(), { organisationId: w.org, spaceId: w.client, slot: "s:1" }, gwDeps(gw));
    expect((await latest((await overview(w.client))!.id)).markdown).toContain(`- Stage in Fennec: Proposal sent (from [[fennec:deal/${DEAL.id}|Renewal]]; checked 10 Nov 2026)`);
    expect(gw.calls[0]!.user).toContain('<fact kind="stage" deal="Renewal" stage="Proposal sent" status="open"/>');
  });

  it("writes a section left 'Not written yet' when the model answers later, and quotes a fact's text (review 9, 12)", async () => {
    const w = await world();
    await db().update(pages).set({ title: 'The "proposal" <final>' }).where(eq(pages.id, w.deck));
    const down = fakeGateway(() => ({ status: 502, body: { error: "admin_502:upstream" } }));
    const blank = await keepPage(db(), { organisationId: w.org, spaceId: w.client, slot: "n:1" }, gwDeps(down));
    expect(blank).toMatchObject({ status: "kept", ai: "stopped" });
    const page = (await overview(w.client))!;
    expect((await latest(page.id)).markdown).toContain("Not written yet: the model did not answer");
    expect(down.calls[0]!.user).toContain('title="The &quot;proposal&quot; &lt;final&gt;"');
    const gw = fakeGateway(() => ({ reply: firstReply(w) }));
    const filled = await keepPage(db(), { organisationId: w.org, spaceId: w.client, slot: "n:2" }, gwDeps(gw, { now: later(2) }));
    expect(filled).toMatchObject({ status: "kept", ai: "written", proposalId: null });
    const md = (await latest(page.id)).markdown!;
    expect(md).toContain("- Decides: [[Ana Lopez]]; their CFO [\\[1\\]](");
    expect(md).toContain('- "can the start move to January?" [\\[1\\]](');
    // A first write the model did not answer is followed by a first reading, not a reading of what changed: the page
    // itself is not sent, and every section is written, none proposed.
    expect(pageIdsSent(gw)).not.toContain(page.id);
    expect(gw.calls[0]!.maxTokens).toBe(PAGE_FIRST_TOKENS);
    expect(md.match(/Not written yet/g) ?? []).toHaveLength(0);
  });

  it("files nothing for a page whose only change would be its days, and proposes no page again after a person declined one (review 10)", async () => {
    const w = await world();
    const { page } = await first(w);
    const before = await latest(page.id);
    // The next day, the same sources and the same answer: no version, no proposal.
    const same = await keepPage(db(), { organisationId: w.org, spaceId: w.client, slot: "d:2" }, gwDeps(fakeGateway(() => ({ reply: firstReply(w) })), { now: new Date(NOW.getTime() + PAGE_DAILY_MS) }));
    expect(same).toMatchObject({ status: "kept", proposalId: null, version: before.number });
    expect((await latest(page.id)).number).toBe(before.number);
    expect(await db().select().from(proposals).where(eq(proposals.pageId, page.id))).toEqual([]);

    const s = await world({ reach: "suggest" });
    const made = await keepPage(db(), { organisationId: s.org, spaceId: s.client, slot: "p:1" }, gwDeps(fakeGateway(() => ({ reply: firstReply(s) }))));
    const proposalId = made.status === "kept" ? made.pageProposalId! : "";
    // The same text again, its days aside, is the proposed page that waits.
    expect(await keepPage(db(), { organisationId: s.org, spaceId: s.client, slot: "p:2", cause: "call" }, gwDeps(fakeGateway(() => ({ reply: firstReply(s) })), { now: new Date(NOW.getTime() + PAGE_DAILY_MS) }))).toMatchObject({ pageProposalId: proposalId });
    expect(await declinePageProposal({ viewer: s.admin, proposalId })).toMatchObject({ ok: true, status: "rejected" });
    const after = await keepPage(db(), { organisationId: s.org, spaceId: s.client, slot: "p:3", cause: "call" }, gwDeps(fakeGateway(() => ({ reply: firstReply(s) })), { now: later(200) }));
    expect(after).toMatchObject({ status: "kept", kept: "declined", pageProposalId: null });
    const open = () => db().select().from(pageProposals).where(and(eq(pageProposals.spaceId, s.client), eq(pageProposals.status, "open")));
    expect(await open()).toEqual([]);
    // A person asking for it is the one way back.
    await keepPage(db(), { organisationId: s.org, spaceId: s.client, slot: "p:4", cause: "asked" }, gwDeps(fakeGateway(() => ({ reply: firstReply(s) })), { now: later(300) }));
    expect(await open()).toHaveLength(1);
  });
});

/**
 * Production: the first real page, written by a real model. A space with no call and nothing sent; two
 * of our own call-prep sheets, two of the client's requirement documents and other pages, 19 in all, of which the run
 * read the four newest. The stand-in gateway answers as the real model did. Names are made up; the faults are exact.
 */
async function kestrel() {
  const s = await seedDocPage();
  const org = s.organisationId;
  await db().update(organisations).set({ name: "Codefox" }).where(eq(organisations.id, org));
  const [o] = await db().select({ domain: organisations.domain }).from(organisations).where(eq(organisations.id, org));
  await db().insert(users).values([
    { id: newId("usr"), organisationId: org, email: `bastian@${o!.domain}`, name: "Bastian Hale", role: "member" },
    { id: newId("usr"), organisationId: org, email: `anselm@${o!.domain}`, name: "Anselm Carter", role: "member" },
    { id: newId("usr"), organisationId: org, email: `nobody@${o!.domain}`, name: "Zofia Unmentioned", role: "member" },
  ]);
  const [ctype] = await db().select({ id: spaceTypes.id }).from(spaceTypes).where(and(eq(spaceTypes.organisationId, org), eq(spaceTypes.key, "clients")));
  const client = newId("spc");
  await db().insert(spaces).values({ id: client, organisationId: org, kind: "shared", typeId: ctype!.id, slug: `kestrel-${client.slice(4).toLowerCase()}`, name: "Kestrel College", visibility: "org", createdBy: s.userId, createdChannel: "editor" });
  await db().insert(spaceMembers).values({ organisationId: org, spaceId: client, userId: s.userId, spaceRight: "manage" });
  const outside = async (title: string, body: string) => {
    const id = await doc(org, s.userId, client, title, body);
    await markUntrusted(db(), { organisationId: org, pageId: id, version: 1 }, "document");
    return id;
  };
  // Oldest first: their two documents, fourteen other pages, a confidential one and a folder, then our two prep sheets,
  // the newest (the four the first real run read were the newest four: both prep sheets among them).
  const brief = await outside("CRM requirements", "Requirements, written by Claire Dunn, Head of Student Services, Kestrel College.\n\nThe CRM must log every WhatsApp enquiry within one minute.\n");
  const qa = await outside("QA requirements", "Every answer must be checked by a member of staff before it is sent. Corin Cole, COO, approves spend.\n");
  const notes: string[] = [];
  for (let i = 1; i <= 14; i++) notes.push(await doc(org, s.userId, client, `Background ${i}`, i === 1 ? `Kestrel has 9,000 students. ${"Long background. ".repeat(600)}` : `Background note ${i} on Kestrel College.`));
  const secret = await doc(org, s.userId, client, "Margin notes", "SECRET-MARGIN: our floor sits below the list price.");
  await db().update(pages).set({ confidential: true }).where(eq(pages.id, secret));
  const folder = newId("pge");
  await db().insert(pages).values({ id: folder, organisationId: org, spaceId: client, sortKey: "zz", kind: "doc", title: "Documents", madeAsFolder: true });
  expect((await writePage({ actor: { id: s.userId, kind: "person" }, organisationId: org, pageId: folder, baseVersion: null, markdown: "", channel: "import", idempotencyKey: newId("job") })).ok).toBe(true);
  const script = await doc(org, s.userId, client, "Call sheet", "Read aloud: For a first project this size it is a fixed price, set after a short scoping conversation.\n");
  await db().update(pages).set({ clientMeta: { kind: "script", audience: "internal" } }).where(eq(pages.id, script));
  const prep = await doc(org, s.userId, client, "Initial call prep: Kestrel College", "Questions to ask them: could you share a week of anonymized WhatsApp query volume?\n\nAndrew leads the call. Anselm joins for the technical questions. Vik Shah, Sales Manager, is the wrong person.\n");
  const identity = await brainIdentity(db(), org, { env: STANDALONE, decide: allow });
  if (!identity.ok) throw new Error("no identity");
  return { ...s, org, client, brief, qa, notes, secret, folder, script, prep, identity };
}

/** As the real model answered: names twice, our own people as their deciders, our prep quoted as their ask and our script as our proposal, every line citing every page it was given. */
const realReply = (k: Awaited<ReturnType<typeof kestrel>>) => {
  const four = [k.prep, k.script, k.brief, k.qa];
  return {
    stands: [{ text: "Kestrel College wants a CRM that logs every WhatsApp enquiry \u2014 no call has been held yet.", pages: four }],
    people: [
      { name: "Claire Dunn", title: "Claire Dunn, Head of Student Services", company: "Kestrel College", email: "", role: "other", text: "Claire Dunn, Head of Student Services, Kestrel College - author of the CRM and QA briefs", pages: four, replaces: "" },
      { name: "Bastian", title: "organizer", company: "Codefox", email: "", role: "decides", text: "Bastian, Codefox - organizer, leads the call", pages: four, replaces: "" },
      { name: "Anselm", title: "", company: "", email: "", role: "champions", text: "Anselm, joins for the technical questions", pages: four, replaces: "" },
      { name: "Corin Cole", title: "COO", company: "Kestrel College", email: "", role: "decides", text: "approves spend", pages: [k.qa], replaces: "" },
      { name: "Vik Shah", title: "Sales Manager", company: "", email: "", role: "sponsor", text: "the wrong person", pages: [k.prep], replaces: "" },
    ],
    asked: [
      { text: "could you share a week of anonymized WhatsApp query volume?", pages: [k.prep], replaces: "" },
      { text: "The CRM must log every WhatsApp enquiry within one minute.", pages: [k.brief, k.prep], replaces: "" },
    ],
    proposed: [{ text: "For a first project this size it is a fixed price, set after a short scoping conversation.", pages: [k.script], replaces: "" }],
    open: [],
  };
};

describe("the first real page (production, 17 Nov 2026)", () => {
  it("reads the whole space the first time, tells the model who we are and what each page is, and writes none of the faults a person saw at once", async () => {
    const k = await kestrel();
    const gw = fakeGateway(() => ({ reply: realReply(k) }));
    const done = await keepPage(db(), { organisationId: k.org, spaceId: k.client, slot: "k:1" }, gwDeps(gw));
    expect(done).toMatchObject({ status: "kept", ai: "written" });

    // Fault 5: every page every reader reads, 18 of them, not the newest four; never the confidential one or a folder.
    const sent = pageIdsSent(gw);
    expect(sent).toHaveLength(18);
    expect(sent).not.toContain(k.secret);
    expect(sent).not.toContain(k.folder);
    // Breadth over depth, and their side first: the documents from outside, then the other pages, then our own plans.
    expect(new Set(sent.slice(0, 2))).toEqual(new Set([k.brief, k.qa]));
    expect(new Set(sent.slice(-2))).toEqual(new Set([k.prep, k.script]));
    const user = gw.calls[0]!.user;
    const cut = Math.floor(FIRST_CHARS.total / 18);
    const long = new RegExp(`<page id="${k.notes[0]}"[^>]*>\\n([\\s\\S]*?)\\n</page>`).exec(user)![1]!;
    expect(long.length).toBe(cut);
    expect(user.length).toBeLessThan(FIRST_CHARS.total + 6000);
    expect(user).not.toContain("SECRET");
    expect(gw.calls[0]!.maxTokens).toBe(PAGE_FIRST_TOKENS);

    // Fault 2 and 3, in the request: who we are, which of the names in the pages are ours, and what kind each page is,
    // as the door's typed facts.
    expect(user).toContain('<fact kind="us" organisation="Codefox"/>');
    expect(user).toContain('<fact kind="ours" person="Bastian Hale"/>');
    expect(user).toContain('<fact kind="ours" person="Anselm Carter"/>');
    expect(user).not.toContain("Zofia");
    expect(user).toContain(`<fact kind="source" page="${k.prep}" is="our-plan"/>`);
    expect(user).toContain(`<fact kind="source" page="${k.script}" is="our-plan"/>`);
    expect(user).toContain(`<fact kind="source" page="${k.brief}" is="outside"/>`);
    expect(user).toContain(`<fact kind="source" page="${k.notes[3]}" is="page"/>`);
    expect(gw.calls[0]!.system).toMatch(/their people only/);
    expect(gw.calls[0]!.system).toMatch(/A question we plan to ask them is not something they asked for/);
    expect(gw.calls[0]!.system).not.toMatch(/[‒-―]/);

    const md = (await latest((await overview(k.client))!.id)).markdown!;
    const section = (heading: string) => md.split(`## ${heading}\n\n`)[1]!.split("\n\n## ")[0]!;
    // Fault 1: one name, once, then the title and the company, then the note.
    const people = section("People").split("\n");
    expect(people).toHaveLength(3);
    expect(people[0]).toMatch(/^- Also: Claire Dunn, Head of Student Services, Kestrel College; author of the CRM and QA briefs \[/);
    expect(people[1]).toMatch(/^- Decides: Corin Cole, COO, Kestrel College; approves spend \[/);
    // A word for who they are that the template does not have is anyone else.
    expect(people[2]).toMatch(/^- Also: Vik Shah, Sales Manager; the wrong person \[/);
    // Fault 2: our own people are not theirs.
    expect(section("People")).not.toMatch(/Bastian|Anselm|Codefox/);
    // Fault 3: our question to them is not their ask, and a line of our script was never proposed. With no call record
    // and nothing sent, "What we proposed" says so rather than guess.
    expect(section("What they asked for")).toMatch(/^- "The CRM must log every WhatsApp enquiry within one minute\." \[\\\[\d+\\\]\]\([^)]*\)$/);
    expect(md).not.toContain("anonymized WhatsApp query volume");
    expect(section("What we proposed")).toBe("Not written yet: no call record or sent version says what was proposed. Record a version as sent in its History, and the next refresh reads it.");
    expect(md).not.toContain("set after a short scoping conversation");
    // Fault 4: a line ends with numbers, at most three, never a title; the titles are under Sources, once each.
    const stands = section("Where it stands");
    expect(stands).toMatch(/^- Kestrel College wants a CRM that logs every WhatsApp enquiry, no call has been held yet\. (\[\\\[\d+\\\]\]\([^)]*\)){3}$/);
    expect(md).not.toMatch(/[‒-―]/);
    expect(md).not.toContain("(from [");
    const sources = section("Sources").trim().split("\n");
    for (const title of ["CRM requirements", "QA requirements", "Initial call prep: Kestrel College", "Call sheet"]) expect(md.split(`[${title}, v1]`)).toHaveLength(2);
    expect(sources.map((l) => Number(/^- \[(\d+)\] \[/.exec(l)![1]))).toEqual(sources.map((_, i) => i + 1));
    // Every number a line cites is listed, and resolves to the exact version there too.
    const cited = new Set([...md.split("## Sources")[0]!.matchAll(/\[\\\[(\d+)\\\]\]\(\/p\/([^/]+)\/cited\?v=1\)/g)].map((m) => `${m[1]}:${m[2]}`));
    expect(cited.size).toBeGreaterThanOrEqual(4);
    for (const c of cited) expect(sources.some((l) => l.startsWith(`- [${c.split(":")[0]}] [`) && l.includes(`/p/${c.split(":")[1]}/cited?v=1)`))).toBe(true);
    // Read broadly, listed narrowly: the pages a line cites and the newest few, never all 18.
    expect(sources.length).toBeLessThan(10);
    // Fault 6: no call and nothing sent, in plain words, with the one dated fact Library holds.
    expect(section("Timeline")).toMatch(/^No call or sent document yet\. The first page was added to this space on \d{1,2} [A-Z][a-z]+ \d{4}\.\n\nRoom visits/);
    expect(md).not.toContain("Nothing yet.\n\nRoom visits");

    // Fault 7: the run's log says how many claims were kept, how many were left out, and why.
    const [run] = await db().select().from(brainRuns).where(eq(brainRuns.id, done.status === "kept" ? done.runId : ""));
    expect(run!.questions).toEqual([
      expect.objectContaining({ pageId: (await overview(k.client))!.id, outcome: "written", edits: 5, unfit: 4, reason: "Left out: 2 naming one of our own people as theirs; 1 quoting our own preparation as their ask; 1 resting on no sent version or call record." }),
    ]);
  });

  it("knows our own preparation by what Library holds of a page, narrowly: a client's plan is not ours", () => {
    expect(isPlan({ title: "Initial call prep: Kestrel College" }, "x")).toBe(true);
    expect(isPlan({ title: "Notes", importKind: "script" }, null)).toBe(true);
    expect(isPlan({ title: "Notes", importKind: "internal_note" }, null)).toBe(true);
    expect(isPlan({ title: "Thursday" }, "---\ntype: call-prep\n---\n\nText.\n")).toBe(true);
    expect(isPlan({ title: "Thursday" }, "# Talking points for Thursday\n\nText.\n")).toBe(true);
    expect(isPlan({ title: "Digital strategy 2027" }, "Their plan for next year.")).toBe(false);
    expect(isPlan({ title: "Project plan" }, "# Project plan\n")).toBe(false);
    expect(isPlan({ title: "CRM requirements", importKind: "deck" }, null)).toBe(false);
  });

  it("reads broadly only the first time: the next run reads what changed, and keeps every number where it was", async () => {
    const k = await kestrel();
    await keepPage(db(), { organisationId: k.org, spaceId: k.client, slot: "k2:1" }, gwDeps(fakeGateway(() => ({ reply: realReply(k) }))));
    const page = (await overview(k.client))!;
    const before = (await latest(page.id)).markdown!;
    const numberOf = (md: string, pageId: string) => Number(new RegExp(`\\[\\\\\\[(\\d+)\\\\\\]\\]\\(/p/${pageId}/`).exec(md)?.[1] ?? new RegExp(`^- \\[(\\d+)\\] \\[[^\\]]*\\]\\(/p/${pageId}/`, "m").exec(md)?.[1]);
    const briefWas = numberOf(before, k.brief);
    expect(briefWas).toBeGreaterThan(0);
    // Five more of our pages change, so the brief is no longer among the newest changes; then their answer arrives as
    // a document from outside. The brief keeps its number and its line under Sources, since a line still cites it.
    for (let i = 1; i <= 5; i++) await doc(k.org, k.userId, k.client, `Later note ${i}`, `Later note ${i}.`);
    const reply2 = await doc(k.org, k.userId, k.client, "Their answers", "We receive about 400 WhatsApp enquiries a week. Can you start in January?\n");
    await markUntrusted(db(), { organisationId: k.org, pageId: reply2, version: 1 }, "document");
    const gw = fakeGateway(() => ({
      reply: {
        stands: [{ text: "They get about 400 WhatsApp enquiries a week.", pages: [reply2] }],
        // The model names someone the page lists already, in other words: not proposed a second time.
        people: [{ name: "Claire Dunn", title: "Head of Student Services", company: "Kestrel College", email: "", role: "champions", text: "sent their answers", pages: [reply2], replaces: "" }],
        asked: [{ text: "Can you start in January?", pages: [reply2], replaces: "" }],
        proposed: [],
        open: [],
      },
    }));
    const done = await keepPage(db(), { organisationId: k.org, spaceId: k.client, slot: "k2:2" }, gwDeps(gw, { now: later(2) }));
    expect(done).toMatchObject({ status: "kept", ai: "written", proposalId: expect.any(String) });
    // Incremental: the overview first, then the four newest changes; a later run's ceiling and no broad read.
    expect(pageIdsSent(gw)[0]).toBe(page.id);
    expect(pageIdsSent(gw)).toHaveLength(5);
    expect(gw.calls[0]!.maxTokens).toBe(PAGE_MAX_TOKENS);
    expect(gw.calls[0]!.system).toMatch(/A number in brackets at the end of one of its lines is that line's source/);
    const after = (await latest(page.id)).markdown!;
    expect(numberOf(after, k.brief)).toBe(briefWas);
    expect(after).toMatch(new RegExp(`^- \\[${briefWas}\\] \\[CRM requirements, v1\\]`, "m"));
    // The new source takes the next number, never one in use; the proposal's line cites it, and Sources lists it.
    const [prop] = await db().select().from(proposals).where(eq(proposals.id, done.status === "kept" ? done.proposalId! : ""));
    const fresh = numberOf(prop!.markdown!, reply2);
    expect(fresh).toBeGreaterThan(Math.max(...[...before.matchAll(/^- \[(\d+)\] /gm)].map((m) => Number(m[1]))));
    expect(prop!.markdown).toContain(`- "Can you start in January?" [\\[${fresh}\\]](/p/${reply2}/cited?v=1)`);
    expect(prop!.markdown!.match(/Claire Dunn/g)).toHaveLength(1);
    expect(after).toMatch(new RegExp(`^- \\[${fresh}\\] \\[Their answers, v1\\]`, "m"));
    // A cited page that is confidential now keeps its number and loses its title: Sources never names it.
    await db().update(pages).set({ confidential: true }).where(eq(pages.id, k.brief));
    await doc(k.org, k.userId, k.client, "One more note", "One more.");
    await keepPage(db(), { organisationId: k.org, spaceId: k.client, slot: "k2:3" }, gwDeps(fakeGateway(() => ({ reply: { stands: [{ text: "They get about 400 WhatsApp enquiries a week.", pages: [reply2] }], people: [], asked: [], proposed: [], open: [] } })), { now: later(4) }));
    const last = (await latest(page.id)).markdown!;
    expect(last).toContain(`- [${briefWas}] A page that is no longer among this space's open pages.`);
    expect(last).not.toContain("[CRM requirements, v1]");
  });
});

describe("a page in the form before 17 Nov 2026", () => {
  /** As production holds it: every line the brain wrote ends `(from [Title, vN](...); checked <day>)`, names twice, one of ours as theirs. */
  async function oldPage(w: World) {
    const from = (...ids: Array<[string, string]>) => ` (from ${ids.map(([id, t]) => `[${t}, v1](/p/${id}/cited?v=1)`).join("; ")}; checked 8 Nov 2026)`;
    const callCite: [string, string] = [w.call, "Weekly sync, 3 Nov 2026"];
    const old = [
      "---\ntype: overview\n---\n",
      "Where things stand with them, on one page. Each line names the source it comes from and the day it was last checked; a line with no source is not written.\n",
      "Kept by the brain, last checked 8 Nov 2026. Each line names its source and the day it was checked.\n",
      `## Where it stands\n\n- They want to start in January.${from(callCite)}\n`,
      `## People\n\n- Decides: Ana Lopez, Ana Lopez, their CFO${from(callCite, [w.deck, "The proposal"])}\n- Champions: Test Admin, Test Admin, founder at Test org${from(callCite)}\n`,
      `## What they asked for\n\n- "can the start move to January?"${from(callCite)}\n`,
      `## What we proposed\n\n- Twelve weeks for one fee of 30,000.${from([w.deck, "The proposal"])}\n`,
      "## Open questions and risks\n\nNothing yet.\n",
      `## Timeline\n\n- 3 Nov 2026: a call, [Weekly sync, 3 Nov 2026, v1](/p/${w.call}/cited?v=1) (checked 8 Nov 2026)\n\nRoom visits and signatures are shown to the people who may see this space's rooms, in [the live briefing](/s/x/briefing).\n`,
      `## Sources\n\n- [Weekly sync, 3 Nov 2026, v1](/p/${w.call}/cited?v=1): the call of 3 Nov 2026\n`,
    ].join("\n");
    const pageId = newId("pge");
    await db().insert(pages).values({ id: pageId, organisationId: w.org, spaceId: w.client, sortKey: "a0overview", kind: "doc", title: "Northwind overview", key: OVERVIEW_KEY, audience: "internal" });
    const wrote = await writePage({ actor: w.identity.actor, organisationId: w.org, pageId, baseVersion: null, markdown: old, channel: "mcp", idempotencyKey: newId("job") });
    if (!wrote.ok) throw new Error(wrote.message);
    // Then a person adds a line of their own, in the old form's manner, and one that links the call.
    const v1 = await latest(pageId);
    const theirs = `- Also: Bo Chen, who told me he signs; see [the sync](/p/${w.call}/cited?v=1).`;
    const edited = v1.markdown!.replace("## What they asked for", `${theirs}\n\n## What they asked for`);
    expect((await writePage({ actor: { id: w.userId, kind: "person" }, organisationId: w.org, pageId, baseVersion: v1.number, markdown: edited, channel: "import", idempotencyKey: newId("job") })).ok).toBe(true);
    return { pageId, theirs };
  }
  const reply = (w: World) => ({ ...firstReply(w), people: [...firstReply(w).people, { name: "Test Admin", title: "founder", company: "Test org", email: "", role: "champions", text: "", pages: [w.call], replaces: "" }] });

  it("is written again once, as the first time: the brain's own lines in the numbered form, a person's lines untouched, and nothing after that but what changes", async () => {
    const w = await world();
    const { pageId, theirs } = await oldPage(w);
    const gw = fakeGateway(() => ({ reply: reply(w) }));
    const done = await keepPage(db(), { organisationId: w.org, spaceId: w.client, slot: "old:1" }, gwDeps(gw));
    expect(done).toMatchObject({ status: "kept", ai: "written", pageId, proposalId: null, version: 3 });
    // Read as the first time: broadly, without the page itself, with the first run's words.
    expect(pageIdsSent(gw)).not.toContain(pageId);
    expect(gw.calls[0]!.system).toContain("Leave replaces empty.");
    const md = (await latest(pageId)).markdown!;
    // No line of the brain's is left in the old form; the person's line is exactly as they wrote it, where they wrote it.
    expect(md).not.toContain("(from [");
    expect(md.match(/checked \d/g)).toHaveLength(2);
    expect(md).toContain(theirs);
    expect(md.indexOf(theirs)).toBeGreaterThan(md.indexOf("## People"));
    expect(md.indexOf(theirs)).toBeLessThan(md.indexOf("## What they asked for"));
    expect(md).toContain(`- Decides: [[Ana Lopez]]; their CFO [\\[1\\]](/p/${w.call}/cited?v=1)\n`);
    expect(md.split("## People")[1]!.split("## ")[0]!.match(/Ana Lopez/g)).toHaveLength(1);
    expect(md).not.toMatch(/Test Admin|Champions/);
    expect(md).toContain(`- "can the start move to January?" [\\[1\\]](/p/${w.call}/cited?v=1)\n`);
    expect(md).toContain(`- Twelve weeks for one fee of 30,000. [\\[2\\]](/p/${w.deck}/cited?v=1)\n`);
    expect(md.match(/Kept by the brain/g)).toHaveLength(1);
    expect(md).toContain("\nKept by the brain, last checked 10 Nov 2026.\n");
    // The opening sentence that said each line names its day is the starter's of today.
    expect(md).not.toContain("the day it was last checked");
    expect(md).toContain("Each line ends with the number of the source it rests on");
    expect(md.match(/^## /gm)).toHaveLength(7);
    expect(md).toContain(`- [1] [Weekly sync, 3 Nov 2026, v1](/p/${w.call}/cited?v=1): the call of 3 Nov 2026\n`);

    // From here it is any page: the next run, with nothing new, asks as a later run and writes and proposes nothing,
    // so every line the brain just wrote is still known as its own.
    const gw2 = fakeGateway(() => ({ reply: firstReply(w) }));
    const again = await keepPage(db(), { organisationId: w.org, spaceId: w.client, slot: "old:2" }, gwDeps(gw2, { now: later(2) }));
    expect(again).toMatchObject({ status: "kept", version: 3, proposalId: null });
    expect(pageIdsSent(gw2)[0]).toBe(pageId);
    expect((await latest(pageId)).markdown).toBe(md);

    // And forgetting the call takes the numbered lines that cite it, as it took the old ones; the person's stays.
    const forgot = await forgetCall(db(), w.org, "m_h6one", new Date().toISOString());
    expect(forgot.purged).toBeGreaterThan(0);
    const after = (await latest(pageId)).markdown!;
    expect(after.split("\n").filter((l) => l.includes(`/p/${w.call}`))).toEqual([theirs]);
    expect(after).toContain(`[\\[2\\]](/p/${w.deck}/cited?v=1)`);
  });

  it("keeps its old lines, which still resolve, while the model does not answer, and is written again on the run it does", async () => {
    const w = await world();
    const { pageId, theirs } = await oldPage(w);
    const down = fakeGateway(() => ({ status: 502, body: { error: "admin_502:upstream" } }));
    const kept = await keepPage(db(), { organisationId: w.org, spaceId: w.client, slot: "old:3" }, gwDeps(down));
    expect(kept).toMatchObject({ status: "kept", ai: "stopped" });
    const md = (await latest(pageId)).markdown!;
    expect(md).toContain(`- Decides: Ana Lopez, Ana Lopez, their CFO (from [Weekly sync, 3 Nov 2026, v1](/p/${w.call}/cited?v=1); [The proposal, v1](/p/${w.deck}/cited?v=1); checked 8 Nov 2026)`);
    expect(md).toContain(theirs);
    // The facts are in the new form already, and the status line says when the sources were last read.
    expect(md).toContain("Kept by the brain, last checked 10 Nov 2026; the sources were last read 8 Nov 2026.");
    expect(md).toMatch(new RegExp(`^- \\[\\d+\\] \\[Weekly sync, 3 Nov 2026, v1\\]\\(/p/${w.call}/cited\\?v=1\\): the call of 3 Nov 2026$`, "m"));
    const gw = fakeGateway(() => ({ reply: reply(w) }));
    await keepPage(db(), { organisationId: w.org, spaceId: w.client, slot: "old:4" }, gwDeps(gw, { now: later(2) }));
    const now = (await latest(pageId)).markdown!;
    expect(now).not.toContain("(from [");
    expect(now).toContain(theirs);
    expect(now).not.toContain("the sources were last read");
  });
});

describe("when it runs", () => {
  it("does nothing on an upgraded install until a manager switches it on", async () => {
    const w = await world();
    await db().update(organisations).set({ brainOnByDefault: null }).where(eq(organisations.id, w.org));
    const gw = fakeGateway(() => ({ reply: firstReply(w) }));
    const at = gwDeps(gw);
    expect(await queuePage(db(), w.org, w.client, "call", at)).toMatchObject({ queued: false, why: "switched-off" });
    expect(await sweepPages(db(), { ...at, organisationIds: [w.org] })).toBe(0);
    expect(await keepPage(db(), { organisationId: w.org, spaceId: w.client, slot: "u:1" }, at)).toMatchObject({ status: "skipped", why: "switched-off" });
    expect(await askForPage(db(), w.admin, w.client, at)).toMatchObject({ queued: false, why: "switched-off" });
    expect(gw.calls).toEqual([]);
    expect(await overview(w.client)).toBeUndefined();
    await setOrgBrain(db(), w.admin, "page", { on: true });
    expect(await sweepPages(db(), { ...at, organisationIds: [w.org] })).toBe(1);
  });

  it("queues a refresh someone who edits the space asks for and answers at once, one waiting run per space, with no model call", async () => {
    const w = await world();
    const gw = fakeGateway(() => ({ reply: firstReply(w) }));
    const at = { env: gw.env(), now: NOW };
    expect(await askForPage(db(), w.admin, w.client, at)).toMatchObject({ queued: true, runAt: NOW, page: null });
    // Asked again in a later window while that one waits: the same run (review 13).
    expect(await askForPage(db(), w.admin, w.client, { ...at, now: later(3) })).toMatchObject({ queued: true, runAt: NOW });
    const jobs = (await db().select().from(jobOutbox).where(and(eq(jobOutbox.kind, PAGE_JOB), eq(jobOutbox.status, "pending")))).filter((j) => j.payload.spaceId === w.client);
    expect(jobs).toHaveLength(1);
    expect(gw.calls).toEqual([]);
    const reader = newId("usr");
    await db().insert(users).values({ id: reader, organisationId: w.org, email: `r-${reader.slice(4).toLowerCase()}@${w.org.slice(4)}.test`, name: "Rea Reader", role: "member" });
    expect(await askForPage(db(), { id: reader, organisationId: w.org, role: "member" }, w.client, at)).toMatchObject({ queued: false, why: "forbidden" });
    const r = await mcp(ctxOf({ id: w.userId, organisationId: w.org, role: "admin" }), "refresh_overview", { space: w.client, idempotency_key: newId("job") });
    expect(r.data).toMatchObject({ queued: true, page: null });
    expect((await mcp(ctxOf({ id: reader, organisationId: w.org }), "refresh_overview", { space: w.client, idempotency_key: newId("job") })).data).toMatchObject({ error: "forbidden" });
    await keepPage(db(), { organisationId: w.org, spaceId: w.client, slot: jobs[0]!.payload.slot as string }, gwDeps(gw));
    await db().update(jobOutbox).set({ status: "done" }).where(eq(jobOutbox.id, jobs[0]!.id));
    const next = await queuePage(db(), w.org, w.client, "call", { env: gw.env(), now: new Date() });
    expect(next.queued && next.runAt.getTime()).toBeGreaterThan(Date.now() + PAGE_FLOOR_MS - 60_000);
    const described = await mcp(ctxOf({ id: w.userId, organisationId: w.org, role: "admin" }), "describe_library");
    const page = (await overview(w.client))!;
    expect((described.data.spaces as Array<Record<string, any>>).find((s) => s.id === w.client)!.overview).toMatchObject({ page_id: page.id, title: "Northwind overview" });
  });

  it("costs what a person changed, never the brain's own writes, and at most so many runs an hour in an organisation (review 13)", async () => {
    const w = await world();
    const gw = fakeGateway(() => ({ reply: firstReply(w) }));
    const { done } = await first(w);
    const runId = done.status === "kept" ? done.runId : "";
    // A day on, nothing new but a briefing the brain wrote in its own run: no run is queued for it.
    const [run] = await db().select({ at: brainRuns.startedAt }).from(brainRuns).where(eq(brainRuns.id, runId));
    const dayOn = new Date(run!.at.getTime() + PAGE_DAILY_MS + 3_600_000);
    await briefSpace(db(), { organisationId: w.org, spaceId: w.client, meeting: null, slot: "b:cost" }, { env: gw.env(), fetchImpl: fakeGateway(() => ({ reply: { points: [] } })).fetchImpl, decide: allow, now: NOW });
    expect(await sweepPages(db(), { ...gwDeps(gw), now: dayOn, organisationIds: [w.org] })).toBe(0);
    // A person's change is a reason.
    const v = await latest(w.ana);
    await writePage({ actor: { id: w.userId, kind: "person" }, organisationId: w.org, pageId: w.ana, baseVersion: v.number, markdown: "Their CFO, and now the COO too.", channel: "import", idempotencyKey: newId("job") });
    expect(await sweepPages(db(), { ...gwDeps(gw), now: dayOn, organisationIds: [w.org] })).toBe(1);

    // At the organisation's ceiling, no further run is queued, in any space, until an hour has room.
    const other = await world();
    for (let i = 0; i < PAGE_ORG_HOURLY; i++) {
      await db().insert(brainRuns).values({ id: newId("brn"), organisationId: other.org, capability: "page", spaceId: other.client, slot: `fill:${i}`, actorId: other.identity.userId, status: "done", finishedAt: new Date() });
    }
    expect(await queuePage(db(), other.org, other.client, "call", { env: gw.env() })).toMatchObject({ queued: false, why: "ceiling" });
    // And a sweep looks at so many spaces, those kept longest ago (or never) first.
    const lastOf = new Map([
      ["spc_b", new Date("2026-11-01")],
      ["spc_c", new Date("2026-10-01")],
    ]);
    expect(sweepOrder([{ id: "spc_b" }, { id: "spc_c" }, { id: "spc_a" }], lastOf, 2, new Map(), 0).map((x) => x.id)).toEqual(["spc_a", "spc_c"]);
  });
});

/** Every change of a proposal accepted as it was proposed, by a person. */
async function acceptAll(w: { org: string; userId: string }, proposalId: string) {
  const changes = await db().select({ number: proposalChanges.number, hash: proposalChanges.hash }).from(proposalChanges).where(eq(proposalChanges.proposalId, proposalId));
  const done = await decideChanges({ actor: { id: w.userId, kind: "person" }, organisationId: w.org, proposalId, decisions: changes.map((c) => ({ number: c.number, hash: c.hash, decision: "accept" as const })) });
  expect(done).toMatchObject({ ok: true, status: "accepted" });
  return done;
}

describe("the re-review (10 Nov 2026)", () => {
  it("reaches every space in turn, however many can never run: the 51st, with a send, gets its run (A)", async () => {
    const w = await world();
    const [ctype] = await db().select({ id: spaceTypes.id }).from(spaceTypes).where(and(eq(spaceTypes.organisationId, w.org), eq(spaceTypes.key, "clients")));
    const make = async (id: string, name: string) => {
      await db().insert(spaces).values({ id, organisationId: w.org, kind: "shared", typeId: ctype!.id, slug: `${name.toLowerCase().replace(/[^a-z0-9]+/g, "-")}-${id.slice(4).toLowerCase()}`, name, visibility: "org", createdBy: w.userId, createdChannel: "editor" });
      return id;
    };
    // Fifty spaces whose managers switched overview pages off, eight with nothing, and one last with a keyed page sent.
    for (let i = 0; i < 50; i++) {
      const id = await make(newId("spc"), `Off ${i}`);
      await db().insert(brainSpaceSettings).values({ organisationId: w.org, spaceId: id, capability: "page", enabled: false, updatedBy: w.userId });
    }
    for (let i = 0; i < 8; i++) await make(newId("spc"), `Quiet ${i}`);
    // Its id sorts after every other: never first by id, by last run or by name.
    const target = await make(`spc_zzzzzzz${newId("spc").slice(-9)}`, "Zeta");
    await db().insert(spaceMembers).values({ organisationId: w.org, spaceId: target, userId: w.userId, spaceRight: "manage" });
    const deck = await doc(w.org, w.userId, target, "Zeta proposal", "Ten weeks.", "proposal");
    await shareByEmail(w.org, w.userId, deck);
    const gw = fakeGateway();
    const jobFor = async (spaceId: string) => (await db().select().from(jobOutbox).where(and(eq(jobOutbox.kind, PAGE_JOB), eq(jobOutbox.status, "pending")))).filter((j) => j.payload.spaceId === spaceId);
    // The rotation pinned to start where an unshuffled one would (it starts at random after a restart).
    await sweepPages(db(), { ...gwDeps(gw), now: new Date(), organisationIds: [w.org], rotationStart: 0 });
    expect(await jobFor(target)).toEqual([]);
    // The next sweep looks first at the spaces the last did not: the send is found.
    await sweepPages(db(), { ...gwDeps(gw), now: new Date(), organisationIds: [w.org], rotationStart: 0 });
    expect(await jobFor(target)).toHaveLength(1);
  });

  it("in a space where AI only suggests, three accepted rounds leave one timeline, one sources list and one status line (C)", async () => {
    const s = await world({ reach: "suggest" });
    const made = await keepPage(db(), { organisationId: s.org, spaceId: s.client, slot: "c3:1" }, gwDeps(fakeGateway(() => ({ reply: firstReply(s) }))));
    expect(await acceptPageProposal({ viewer: s.admin, proposalId: made.status === "kept" ? made.pageProposalId! : "" })).toMatchObject({ ok: true });
    const page = (await overview(s.client))!;
    for (const [i, meeting] of ["m_h6r2", "m_h6r3"].entries()) {
      const c = await filedCall(s.org, s.userId, s.client, meeting, `Round ${i + 2}, 9 Nov 2026`, `2026-11-0${7 + i}T10:00:00.000Z`, `Round ${i + 2}: Cy Grant decides.\n`);
      const reply = { stands: [{ text: `Round ${i + 2} happened.`, pages: [c] }], people: [], asked: [], proposed: [], open: [] };
      const round = await keepPage(db(), { organisationId: s.org, spaceId: s.client, slot: `c3:${i + 2}` }, gwDeps(fakeGateway(() => ({ reply })), { now: later(2 * (i + 1)) }));
      expect(round).toMatchObject({ status: "kept", proposalId: expect.any(String) });
      await acceptAll(s, round.status === "kept" ? round.proposalId! : "");
    }
    const md = (await latest(page.id)).markdown!;
    expect(md.match(/^## Timeline$/gm)).toHaveLength(1);
    expect(md.match(/^## Sources$/gm)).toHaveLength(1);
    expect(md.match(/Kept by the brain, last checked/g)).toHaveLength(1);
    expect(md.match(/: a call, \[Weekly sync, 3 Nov 2026, v1\]/g)).toHaveLength(1);
    expect(md.match(/^- \[\d+\] \[Weekly sync, 3 Nov 2026, v1\]\(/gm)).toHaveLength(1);
    expect(md).toContain("Round 3 happened.");
    expect(md).not.toContain("Round 2 happened.");
  });

  it("proposes the next addition after a person accepted one, and marks the accepted version as outside text (B, 11)", async () => {
    const w = await world();
    const { page } = await first(w);
    const call2 = await filedCall(w.org, w.userId, w.client, "m_h6acc", "Kick-off, 9 Nov 2026", "2026-11-09T10:00:00.000Z", "Cy Grant is their new CFO. Dee Park champions it.\n");
    const cy = { reply: { stands: [{ text: "Cy Grant decides now.", pages: [call2] }], people: [{ name: "Cy Grant", role: "decides", text: "", pages: [call2], replaces: "" }], asked: [], proposed: [], open: [] } };
    const p2 = await keepPage(db(), { organisationId: w.org, spaceId: w.client, slot: "b:2" }, gwDeps(fakeGateway(() => cy), { now: later(2) }));
    await acceptAll(w, p2.status === "kept" ? p2.proposalId! : "");
    const accepted = await latest(page.id);
    expect(accepted.markdown).toContain("- Decides: Cy Grant [\\[");
    expect((await untrustedVersions(page.id)).has(accepted.id)).toBe(true);
    const dee = { reply: { stands: [{ text: "Cy Grant decides now.", pages: [call2] }], people: [{ name: "Dee Park", role: "champions", text: "", pages: [call2], replaces: "" }], asked: [], proposed: [], open: [] } };
    const p3 = await keepPage(db(), { organisationId: w.org, spaceId: w.client, slot: "b:3" }, gwDeps(fakeGateway(() => dee), { now: later(4) }));
    expect(p3).toMatchObject({ status: "kept", proposalId: expect.any(String) });
    expect((await latest(page.id)).markdown).not.toContain("Dee Park");
  });

  it("forgetting a call drops its text from the brain's closed briefing proposals too (item 1, briefings)", async () => {
    const w = await world();
    const gw = fakeGateway(() => ({ reply: { points: [] } }));
    const b1 = await briefSpace(db(), { organisationId: w.org, spaceId: w.client, meeting: null, slot: "fb:1" }, { env: gw.env(), fetchImpl: gw.fetchImpl, decide: allow, now: NOW });
    expect(b1).toMatchObject({ status: "made" });
    // AI may only suggest here now: the next briefing is a proposal on the page, which a person turns down.
    await db().update(spaceTypes).set({ agents: "suggest" }).where(and(eq(spaceTypes.organisationId, w.org), eq(spaceTypes.key, "clients")));
    const b2 = await briefSpace(db(), { organisationId: w.org, spaceId: w.client, meeting: null, slot: "fb:2" }, { env: gw.env(), fetchImpl: gw.fetchImpl, decide: allow, now: later(8) });
    const proposalId = b2.status === "made" ? b2.proposalId! : "";
    expect((await db().select().from(proposals).where(eq(proposals.id, proposalId)))[0]!.markdown).toContain(`/p/${w.call}`);
    expect(await decideChanges({ actor: { id: w.userId, kind: "person" }, organisationId: w.org, proposalId, all: "reject" })).toMatchObject({ ok: true, status: "rejected" });
    await forgetCall(db(), w.org, "m_h6one", new Date().toISOString());
    const [after] = await db().select().from(proposals).where(eq(proposals.id, proposalId));
    expect(after).toMatchObject({ status: "rejected", markdown: null });
    expect(JSON.stringify(await db().select({ a: proposalChanges.baseMarkdown, b: proposalChanges.proposedMarkdown }).from(proposalChanges).where(eq(proposalChanges.proposalId, proposalId)))).not.toContain(`/p/${w.call}`);
  });

  it("marks at acceptance only the brain's proposed overview, and says so where it may not mark one (item 6)", async () => {
    const s = await world({ reach: "suggest" });
    // A person's own proposed page keyed overview is marked as its people choose: accepting it marks nothing.
    const theirs = await proposeNewPage({ actor: { id: s.userId, kind: "person" }, viewer: s.admin, spaceId: s.client, parentId: null, title: "Our overview", markdown: "Notes.", pageKey: OVERVIEW_KEY, idempotencyKey: newId("job"), mcpSessionId: null });
    expect(theirs).toMatchObject({ ok: true });
    const editor = newId("usr");
    await db().insert(users).values({ id: editor, organisationId: s.org, email: `e-${editor.slice(4).toLowerCase()}@${s.org.slice(4)}.test`, name: "Eve Editor", role: "member" });
    await db().insert(spaceMembers).values({ organisationId: s.org, spaceId: s.client, userId: editor, spaceRight: "edit" });
    expect(await acceptPageProposal({ viewer: { id: editor, organisationId: s.org, role: "member" }, proposalId: theirs.ok ? theirs.proposalId : "" })).toMatchObject({ ok: true });
    const page = (await overview(s.client))!;
    expect(page.audience).toBeNull();
    // The brain may not mark it here: its proposal says so instead.
    const run = await keepPage(db(), { organisationId: s.org, spaceId: s.client, slot: "u6:1" }, gwDeps(fakeGateway(() => ({ reply: firstReply(s) }))));
    const [p] = await db().select().from(proposals).where(eq(proposals.id, run.status === "kept" ? run.proposalId! : ""));
    expect(p!.note).toContain(UNMARKED_NOTE);
    expect((await overview(s.client))!.audience).toBeNull();
  });

  it("a person's Refresh turns a waiting run into theirs, so a declined proposed page is proposed again (item 10)", async () => {
    const s = await world({ reach: "suggest" });
    const made = await keepPage(db(), { organisationId: s.org, spaceId: s.client, slot: "rf:1" }, gwDeps(fakeGateway(() => ({ reply: firstReply(s) }))));
    await declinePageProposal({ viewer: s.admin, proposalId: made.status === "kept" ? made.pageProposalId! : "" });
    const gw = fakeGateway(() => ({ reply: firstReply(s) }));
    expect(await queuePage(db(), s.org, s.client, "call", { env: gw.env(), now: later(2) })).toMatchObject({ queued: true });
    expect(await askForPage(db(), s.admin, s.client, { env: gw.env(), now: later(2) })).toMatchObject({ queued: true });
    const [job] = (await db().select().from(jobOutbox).where(and(eq(jobOutbox.kind, PAGE_JOB), eq(jobOutbox.status, "pending")))).filter((j) => j.payload.spaceId === s.client);
    expect(job!.payload.cause).toBe("asked");
    await keepPage(db(), { organisationId: s.org, spaceId: s.client, slot: job!.payload.slot as string, cause: job!.payload.cause as "asked" }, gwDeps(gw, { now: later(2) }));
    expect(await db().select().from(pageProposals).where(and(eq(pageProposals.spaceId, s.client), eq(pageProposals.status, "open")))).toHaveLength(1);
  });

  it("answers refresh_overview at the hourly limit as busy, with when to ask again", async () => {
    const w = await world();
    for (let i = 0; i < PAGE_ORG_HOURLY; i++) {
      await db().insert(brainRuns).values({ id: newId("brn"), organisationId: w.org, capability: "page", spaceId: w.client, slot: `full:${i}`, actorId: w.identity.userId, status: "done", finishedAt: new Date() });
    }
    const r = await mcp(ctxOf({ id: w.userId, organisationId: w.org, role: "admin" }), "refresh_overview", { space: w.client, idempotency_key: newId("job") });
    expect(r.data).toMatchObject({ error: "busy", retry_at: expect.any(String) });
    expect(new Date(r.data.retry_at as string).getTime()).toBeGreaterThan(Date.now());
  });
});

describe("the follow-ons (10 Nov 2026)", () => {
  it("a sweep that stops at its limit marks only the spaces it looked at, so the rest come first next time (a)", async () => {
    const w = await world();
    const [ctype] = await db().select({ id: spaceTypes.id }).from(spaceTypes).where(and(eq(spaceTypes.organisationId, w.org), eq(spaceTypes.key, "clients")));
    // More spaces with a call filed than one sweep queues.
    const ids = [w.client];
    for (let i = 0; i < 25; i++) {
      const id = newId("spc");
      await db().insert(spaces).values({ id, organisationId: w.org, kind: "shared", typeId: ctype!.id, slug: `busy-${i}-${id.slice(4).toLowerCase()}`, name: `Busy ${i}`, visibility: "org", createdBy: w.userId, createdChannel: "editor" });
      await db().insert(spaceMembers).values({ organisationId: w.org, spaceId: id, userId: w.userId, spaceRight: "manage" });
      await filedCall(w.org, w.userId, id, `m_h6busy${i}`, `Call ${i}, 5 Nov 2026`, "2026-11-05T10:00:00.000Z", "A call.\n");
      ids.push(id);
    }
    expect(await sweepPages(db(), { ...gwDeps(fakeGateway()), now: new Date(), organisationIds: [w.org], rotationStart: 0 })).toBe(20);
    const queuedFor = new Set((await db().select().from(jobOutbox).where(and(eq(jobOutbox.kind, PAGE_JOB), eq(jobOutbox.status, "pending")))).map((j) => j.payload.spaceId as string));
    const left = ids.filter((id) => !queuedFor.has(id));
    expect(left).toHaveLength(6);
    // Those the sweep stopped before were never looked at: the next sweep begins with them.
    expect(new Set(sweepOrder(ids.map((id) => ({ id })), new Map(), left.length, undefined, 0).map((x) => x.id))).toEqual(new Set(left));
  });

  it("starts its rotation where it is told among the spaces it has not looked at, so a restart starts somewhere else (b)", () => {
    const four = ["spc_a", "spc_b", "spc_c", "spc_d"].map((id) => ({ id }));
    const ids = (start: number, looked = new Map<string, number>(), limit = 2) => sweepOrder(four, new Map(), limit, looked, start).map((x) => x.id);
    expect(ids(0)).toEqual(["spc_a", "spc_b"]);
    expect(ids(0.5)).toEqual(["spc_c", "spc_d"]);
    // A space already looked at comes after every one not yet looked at, wherever the rotation started.
    expect(ids(0.5, new Map([["spc_a", 1]]), 4)).toEqual(["spc_c", "spc_d", "spc_b", "spc_a"]);
  });

  it("gives a person's Refresh one run after a run already under way, which read the space before they asked (c)", async () => {
    const w = await world();
    const at = { env: fakeGateway().env(), now: NOW };
    const pending = async () => (await db().select().from(jobOutbox).where(and(eq(jobOutbox.kind, PAGE_JOB), eq(jobOutbox.status, "pending")))).filter((j) => j.payload.spaceId === w.client);
    expect(await queuePage(db(), w.org, w.client, "call", at)).toMatchObject({ queued: true, runAt: NOW });
    const [job] = await pending();
    await db().update(jobOutbox).set({ status: "running" }).where(eq(jobOutbox.id, job!.id));
    // Another trigger rides on the run under way: the sweep finds what happened since it began.
    expect(await queuePage(db(), w.org, w.client, "call", at)).toMatchObject({ queued: true, runAt: NOW });
    expect(await pending()).toEqual([]);
    // A person's Refresh gets one more, after the running one's floor, as theirs; asking again rides on that one.
    expect(await askForPage(db(), w.admin, w.client, at)).toMatchObject({ queued: true, runAt: later(1) });
    expect(await askForPage(db(), w.admin, w.client, at)).toMatchObject({ queued: true, runAt: later(1) });
    const follow = await pending();
    expect(follow.map((j) => j.payload.cause)).toEqual(["asked"]);
    await db().update(jobOutbox).set({ status: "done" }).where(inArray(jobOutbox.id, [job!.id, follow[0]!.id]));
  });

  it("forgetting a call takes the overview's lines that cite it, written as an agent the brain no longer acts as (item 5)", async () => {
    const w = await world();
    const { page } = await first(w);
    expect((await latest(page.id)).markdown).toContain(`/p/${w.call}`);
    const another = newId("usr");
    await db().insert(users).values({ id: another, organisationId: w.org, kind: "agent", ownerUserId: w.userId, email: `agent-${another.slice(4).toLowerCase()}@agents.test`, name: "Another brain", role: "member" });
    expect(await setBrainIdentity(db(), w.admin, another)).toBe(true);
    expect((await forgetCall(db(), w.org, "m_h6one", new Date().toISOString())).purged).toBeGreaterThan(0);
    expect((await latest(page.id)).markdown).not.toContain(`/p/${w.call}`);
  });

  it("marks the brain's accepted proposal and proposed overview as its own after a manager names another agent (d)", async () => {
    const newAgent = async (w: World) => {
      const id = newId("usr");
      await db().insert(users).values({ id, organisationId: w.org, kind: "agent", ownerUserId: w.userId, email: `agent-${id.slice(4).toLowerCase()}@agents.test`, name: "Another brain", role: "member" });
      expect(await setBrainIdentity(db(), w.admin, id)).toBe(true);
    };
    // A proposal on the page, accepted after the brain was given another agent: still outside text.
    const w = await world();
    const { page } = await first(w);
    const call2 = await filedCall(w.org, w.userId, w.client, "m_h6rename", "Kick-off, 9 Nov 2026", "2026-11-09T10:00:00.000Z", "Cy Grant is their new CFO.\n");
    const cy = { reply: { stands: [{ text: "Cy Grant decides now.", pages: [call2] }], people: [{ name: "Cy Grant", role: "decides", text: "", pages: [call2], replaces: "" }], asked: [], proposed: [], open: [] } };
    const p2 = await keepPage(db(), { organisationId: w.org, spaceId: w.client, slot: "d:2" }, gwDeps(fakeGateway(() => cy), { now: later(2) }));
    await newAgent(w);
    await acceptAll(w, p2.status === "kept" ? p2.proposalId! : "");
    const accepted = await latest(page.id);
    expect(accepted.markdown).toContain("- Decides: Cy Grant [\\[");
    expect((await untrustedVersions(page.id)).has(accepted.id)).toBe(true);

    // A proposed overview, where AI only suggests, accepted after the same: internal, and outside text.
    const s = await world({ reach: "suggest" });
    const made = await keepPage(db(), { organisationId: s.org, spaceId: s.client, slot: "d:p" }, gwDeps(fakeGateway(() => ({ reply: firstReply(s) }))));
    await newAgent(s);
    expect(await acceptPageProposal({ viewer: s.admin, proposalId: made.status === "kept" ? made.pageProposalId! : "" })).toMatchObject({ ok: true });
    const proposed = (await overview(s.client))!;
    expect(proposed.audience).toBe("internal");
    expect((await untrustedVersions(proposed.id)).size).toBe(1);
  });

  it("does not mark at acceptance a proposed overview an agent the brain once acted as made later for its own person", async () => {
    const s = await world({ reach: "suggest" });
    const sam = newId("usr");
    await db().insert(users).values({ id: sam, organisationId: s.org, kind: "agent", ownerUserId: s.userId, email: `agent-${sam.slice(4).toLowerCase()}@agents.test`, name: "Sam's agent", role: "member" });
    expect(await setBrainIdentity(db(), s.admin, sam)).toBe(true);
    expect(await setBrainIdentity(db(), s.admin, s.identity.userId)).toBe(true);
    const viewer = { id: sam, organisationId: s.org, role: "member" as const, kind: "agent" as const };
    const theirs = await proposeNewPage({ actor: { id: sam, kind: "agent" }, viewer, spaceId: s.client, parentId: null, title: "Sam's overview", markdown: "Notes.", pageKey: OVERVIEW_KEY, idempotencyKey: newId("job"), mcpSessionId: "mcs_0123456789abcdef" });
    if (!theirs.ok) throw new Error(theirs.message);
    expect(await acceptPageProposal({ viewer: s.admin, proposalId: theirs.proposalId })).toMatchObject({ ok: true });
    const page = (await overview(s.client))!;
    expect(page.audience).toBeNull();
    expect((await untrustedVersions(page.id)).size).toBe(0);
  });

  it("an agent the brain once acted as keeps what it wrote later for its own person; what the brain wrote as it, in its runs, still goes with a forgotten call", async () => {
    const w = await world();
    // Sam's own agent is named as the brain for a while: its runs write the overview, then propose a change citing the
    // call, which a person accepts.
    const sam = newId("usr");
    await db().insert(users).values({ id: sam, organisationId: w.org, kind: "agent", ownerUserId: w.userId, email: `agent-${sam.slice(4).toLowerCase()}@agents.test`, name: "Sam's agent", role: "member" });
    expect(await setBrainIdentity(db(), w.admin, sam)).toBe(true);
    const { page } = await first(w);
    expect((await latest(page.id)).authorIds).toEqual([sam]);
    const call2 = await filedCall(w.org, w.userId, w.client, "m_h6sam", "Check-in, 9 Nov 2026", "2026-11-09T10:00:00.000Z", "Cy Grant is their new CFO.\n");
    const cites = [call2, w.call];
    const cy = { reply: { stands: [{ text: "Cy Grant decides now.", pages: cites }], people: [{ name: "Cy Grant", role: "decides", text: "", pages: cites, replaces: "" }], asked: [], proposed: [], open: [] } };
    const run = await keepPage(db(), { organisationId: w.org, spaceId: w.client, slot: "sam:1" }, gwDeps(fakeGateway(() => cy), { now: later(2) }));
    await acceptAll(w, run.status === "kept" ? run.proposalId! : "");
    const accepted = await latest(page.id);
    expect(accepted.markdown).toContain("- Decides: Cy Grant [\\[");
    // A person's acceptance is written under no session of its own, Sam's agent its co-author.
    expect(accepted).toMatchObject({ channel: "proposal", mcpSessionId: null, authorIds: [w.userId, sam] });
    // The brain's own agent is named back. Later, acting for Sam in its own session, Sam's agent adds a line citing the
    // call, and proposes another.
    expect(await setBrainIdentity(db(), w.admin, w.identity.userId)).toBe(true);
    const own = { actor: { id: sam, kind: "agent" as const }, organisationId: w.org, pageId: page.id, mcpSessionId: "mcs_0123456789abcdef" };
    const line = `- Sam's agent: Ana asked for a pilot first, see [the sync](/p/${w.call}/cited?v=1).`;
    const before = await latest(page.id);
    expect((await writePage({ ...own, baseVersion: before.number, markdown: `${before.markdown}\n${line}\n`, channel: "mcp", idempotencyKey: newId("job") })).ok).toBe(true);
    const wrote = await latest(page.id);
    const asked = `- Sam's agent suggests: a pilot in January, as [the sync](/p/${w.call}/cited?v=1) said.`;
    const proposal = await proposeEdit({ ...own, baseVersion: wrote.number, markdown: `${wrote.markdown}\n${asked}\n`, idempotencyKey: newId("job") });
    if (!proposal.ok) throw new Error(proposal.message);

    expect((await forgetCall(db(), w.org, "m_h6one", new Date().toISOString())).purged).toBeGreaterThan(0);
    const after = (await latest(page.id)).markdown!;
    // What the brain wrote as Sam's agent goes: its runs' lines, and the line of its proposal a person accepted.
    expect(after).not.toContain("They want to start in January");
    expect(after).not.toContain("Cy Grant decides now.");
    expect(after).not.toContain("Decides: Cy Grant");
    // What Sam's agent wrote for Sam stays: its line, and its proposal, still open with its text.
    expect(after).toContain(line);
    const [left] = await db().select().from(proposals).where(eq(proposals.id, proposal.proposalId));
    expect(left).toMatchObject({ status: "open" });
    expect(left!.markdown).toContain(asked);
    // Accepted, it is a person's acceptance of Sam's agent's words: not marked as the brain's outside text.
    await acceptAll(w, proposal.proposalId);
    const taken = await latest(page.id);
    expect(taken.markdown).toContain(asked);
    expect((await untrustedVersions(page.id)).has(taken.id)).toBe(false);
  });
});
