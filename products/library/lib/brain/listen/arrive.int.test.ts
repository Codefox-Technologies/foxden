import { buildMeetingDeleted, buildMeetingEnhanced, type MeetingEnhancedInput } from "@codefox/shared/contracts/events.ts";
import type { FennecPlacementAnswer } from "@codefox/shared/contracts/library-fennec.ts";
import { and, desc, eq, isNull, like, sql } from "drizzle-orm";
import { describe, expect, it, vi } from "vitest";
import { parseEnv } from "@/lib/config/env";
import { getDb } from "@/lib/db/client";
import { audit, brainCallLoads, brainCallPages, brainCalls, brainSettings, docState, jobOutbox, organisations, pageProposals, pages, proposalChanges, proposals, shares, spaceMembers, spaces, spaceTypes, versions } from "@/lib/db/schema";
import { newId } from "@/lib/ids";
import { seedDocPage } from "@/lib/test/factories";
import { writePage } from "@/lib/write/write";
import { forgetGatewayStatus } from "@/lib/ai/status";
import { fakeGateway } from "@/lib/ask/test-gateway";
import { briefSpace } from "../brief/write";
import { brainIdentity } from "../identity";
import { setOrgBrain } from "../settings";
import { fileCall, type ListenDeps } from "./file";
import { forgetCall } from "./forget";
import { receiveArctic } from "./receive";
import { callKey } from "./render";
import { sweepCalls } from "./sweep";
import { waitingReasons } from "./waiting";

vi.hoisted(() => {
  process.env.LIBRARY_ARCTIC_SECRET = "arctic-library-test-secret-of-at-least-32-chars";
});

/**
 * Calls arrive (H3): which calls Arctic sends is an admin's choice (shared with the organisation, the default; or every
 * call matched to a company, private ones filed only in their company's space), a call with no company goes to a
 * space an admin names (only one shared with the organisation), a waiting call says what would place it, and an
 * install paired before all this sees nothing new until a person chooses. Fennec's placement is a stand-in.
 */

const db = () => getDb();
const STANDALONE = parseEnv({ DATABASE_URL: process.env.DATABASE_URL ?? "postgres://x/library_test", BASE_URL: "http://127.0.0.1:3480", APP_SECRET: "a-secret-of-at-least-thirty-two-characters" });
const allow = async () => ({ allow: true, wouldDeny: false, reason: null });
// A briefing is written only where AI is on (Admin connected and serving a model): the stand-in gateway serves one and
// covers nothing, so the page stays the facts. The brain's agent is made first, as on an install without Admin.
const gw = fakeGateway(() => ({ reply: { points: [] } }));
const briefWithAi = async (input: Parameters<typeof briefSpace>[1], now?: Date) => {
  await brainIdentity(getDb(), input.organisationId, { env: STANDALONE, decide: allow });
  return briefSpace(getDb(), input, { env: gw.env(), fetchImpl: gw.fetchImpl, decide: allow, ...(now ? { now } : {}) });
};
const ID = "m_7f3a2b1c0d9e";

async function world(opts: { upgraded?: boolean } = {}) {
  const s = await seedDocPage();
  // An install from before 0064 (brain_on_by_default NULL) where an admin switched call notes on, as production is.
  if (opts.upgraded) {
    await db().update(organisations).set({ brainOnByDefault: null }).where(eq(organisations.id, s.organisationId));
  }
  const admin = { id: s.userId, organisationId: s.organisationId, role: "admin" as const };
  if (opts.upgraded) await setOrgBrain(db(), admin, "listen", { on: true, options: { folder: "Calls", waitingDays: 14 } });
  const [type] = await db().select({ id: spaceTypes.id }).from(spaceTypes).where(and(eq(spaceTypes.organisationId, s.organisationId), eq(spaceTypes.key, "clients")));
  const client = newId("spc");
  await db().insert(spaces).values({ id: client, organisationId: s.organisationId, kind: "shared", typeId: type!.id, slug: `northwind-${client.slice(4).toLowerCase()}`, name: "Northwind", visibility: "org", createdBy: s.userId, createdChannel: "editor", linkedRecordId: "cmp_northwind" });
  await db().insert(spaceMembers).values({ organisationId: s.organisationId, spaceId: client, userId: s.userId, spaceRight: "manage" });
  const northwind: FennecPlacementAnswer = { companies: [{ id: "cmp_northwind", name: "Northwind", deal: { id: "dl_renewal", title: "Northwind renewal", stage: "Proposal" } }] };
  const nospace: FennecPlacementAnswer = { companies: [{ id: "cmp_harbour", name: "Harbour Freight", deal: null }] };
  const deps = (answer: FennecPlacementAnswer): ListenDeps => ({ env: STANDALONE, decide: allow, place: async () => ({ ok: true, answer }) });
  const outside = [
    { email: "ana@northwind.example", name: "Ana Lopez", external: true },
    { email: `admin@${s.organisationId.slice(4)}`, name: "Sam Seller", external: false },
  ];
  const meeting = (over: Partial<MeetingEnhancedInput> = {}) =>
    buildMeetingEnhanced({
      orgId: s.organisationId,
      meetingId: ID,
      title: "Weekly sync",
      sourceUrl: `https://meet.example.test/?meeting=${ID}`,
      startedAt: "2026-11-04T10:00:00.000Z",
      durationSec: 1800,
      attendees: outside,
      summary: { tldr: "Plans for the week.", decisions: ["Ship on Friday."], actionItems: [{ text: "Write the notes.", owner: "Sam" }], topics: ["Planning"] },
      notes: "## Context\n\nA quiet week.",
      visibility: "org",
      emittedAt: "2026-11-04T11:00:00.000Z",
      ...over,
    });
  const privately = (over: Partial<MeetingEnhancedInput> = {}) => meeting({ visibility: "private", allowScoped: true, viewerEmails: ["sam@example.test"], ...over });
  const pageIn = async (spaceId: string) => {
    const [row] = await db().select().from(pages).where(and(eq(pages.spaceId, spaceId), eq(pages.key, callKey(ID)), isNull(pages.trashedAt)));
    return row ?? null;
  };
  const call = async () => (await db().select().from(brainCalls).where(and(eq(brainCalls.organisationId, s.organisationId), eq(brainCalls.meetingId, ID))))[0] ?? null;
  const jobs = async (kind: string) => db().select().from(jobOutbox).where(and(eq(jobOutbox.kind, kind), sql`${jobOutbox.payload}->>'organisationId' = ${s.organisationId}`));
  return { ...s, admin, client, team: s.spaceId, northwind, nospace, deps, meeting, privately, pageIn, call, jobs };
}

describe("an install paired before H3", () => {
  it("sees nothing new until a person chooses: no private call, no internal call, no call filed without a company, nothing told Arctic, nothing loaded", async () => {
    const w = await world({ upgraded: true });
    expect(await receiveArctic(db(), w.privately())).toEqual({ ok: false, status: 400, error: "not_exportable" });
    expect(await w.call()).toBeNull();
    expect(await receiveArctic(db(), w.meeting({ attendees: [{ email: "sam@example.test", name: "Sam", external: false }] }))).toEqual({ ok: true, outcome: "ignored" });
    expect(await w.call()).toBeNull();
    // A call whose company has no space waits, as before, and is forgotten after its days.
    expect(await receiveArctic(db(), w.meeting())).toEqual({ ok: true, outcome: "taken" });
    expect(await fileCall(db(), w.organisationId, ID, w.deps(w.nospace))).toEqual({ status: "waiting", waitingFor: "no-client-space" });
    expect(await w.pageIn(w.team)).toBeNull();
    expect(await db().select().from(brainCallPages).where(eq(brainCallPages.organisationId, w.organisationId))).toEqual([]);
    // An option an admin changes that is not one of H3's tells Arctic nothing.
    await setOrgBrain(db(), w.admin, "listen", { options: { folder: "Call notes" } });
    expect(await w.jobs("library.deliver.brain.arctic-calls")).toEqual([]);
    expect(await w.jobs("library.deliver.brain.load")).toEqual([]);
    expect(await db().select().from(brainCallLoads).where(eq(brainCallLoads.organisationId, w.organisationId))).toEqual([]);
    await sweepCalls(db(), new Date(Date.now() + 15 * 86_400_000));
    expect(await w.call()).toBeNull();
  });
});

describe("which calls arrive", () => {
  it("a call not shared with the organisation is taken only once a manager chose every matched call, and Arctic is told", async () => {
    const w = await world();
    expect(await receiveArctic(db(), w.privately())).toEqual({ ok: false, status: 400, error: "not_exportable" });
    await setOrgBrain(db(), w.admin, "listen", { options: { calls: "matched" } });
    expect(await w.jobs("library.deliver.brain.arctic-calls")).toHaveLength(1);
    expect(await receiveArctic(db(), w.privately())).toEqual({ ok: true, outcome: "taken" });
    const held = await w.call();
    expect(held).toMatchObject({ status: "waiting", shared: false });
    // Who could read it in Arctic is not kept: a space's readers are not a meeting's viewers.
    expect(JSON.stringify(held!.payload)).not.toContain("sam@example.test");
    expect(await fileCall(db(), w.organisationId, ID, w.deps(w.northwind))).toMatchObject({ status: "filed", spaces: [w.client] });
    expect(await w.pageIn(w.client)).not.toBeNull();
  });

  it("a private call that matches no company never goes to the space for calls with no company", async () => {
    const w = await world();
    await setOrgBrain(db(), w.admin, "listen", { options: { calls: "matched", unmatchedSpaceId: w.team } });
    await receiveArctic(db(), w.privately());
    expect(await fileCall(db(), w.organisationId, ID, w.deps(w.nospace))).toEqual({ status: "waiting", waitingFor: "no-client-space" });
    expect(await fileCall(db(), w.organisationId, ID, w.deps({ companies: [] }))).toEqual({ status: "waiting", waitingFor: "no-client" });
    expect(await w.pageIn(w.team)).toBeNull();
  });

  it("back to shared calls only, the private calls Library holds are forgotten, a page only the brain wrote trashed", async () => {
    const w = await world();
    await setOrgBrain(db(), w.admin, "listen", { options: { calls: "matched" } });
    await receiveArctic(db(), w.privately());
    await fileCall(db(), w.organisationId, ID, w.deps(w.northwind));
    const page = (await w.pageIn(w.client))!;
    await setOrgBrain(db(), w.admin, "listen", { options: { calls: "shared" } });
    expect(await w.call()).toMatchObject({ status: "withdrawn", payload: null });
    const [forget] = await w.jobs("library.deliver.brain.forget");
    expect(forget).toBeDefined();
    const p = forget!.payload as { meetingId: string; emittedAt: string };
    expect(await forgetCall(db(), w.organisationId, p.meetingId, p.emittedAt)).toMatchObject({ trashed: 1 });
    expect(await w.pageIn(w.client)).toBeNull();
    for (const v of await db().select({ markdown: versions.markdown }).from(versions).where(eq(versions.pageId, page.id))) expect(v.markdown ?? "").not.toContain("Ship on Friday.");
    // And a private push now is refused again.
    expect(await receiveArctic(db(), w.privately({ emittedAt: "2026-11-06T09:00:00.000Z" }))).toEqual({ ok: false, status: 400, error: "not_exportable" });
    expect(await w.jobs("library.deliver.brain.arctic-calls")).toHaveLength(2);
  });
});

describe("when Arctic's copy of the choice drifts (H3 review)", () => {
  it("a private push while Library asks for shared calls withdraws the copy Library holds, and answers 2xx", async () => {
    const w = await world();
    await receiveArctic(db(), w.meeting());
    await fileCall(db(), w.organisationId, ID, w.deps(w.northwind));
    const page = (await w.pageIn(w.client))!;
    // Arctic still believes it was asked for every matched call, and pushes the call it made private.
    expect(await receiveArctic(db(), w.privately({ emittedAt: "2026-11-04T12:00:00.000Z" }))).toEqual({ ok: true, outcome: "forgotten" });
    expect(await w.call()).toMatchObject({ status: "withdrawn", payload: null });
    const [forget] = await w.jobs("library.deliver.brain.forget");
    const p = forget!.payload as { meetingId: string; emittedAt: string };
    expect(await forgetCall(db(), w.organisationId, p.meetingId, p.emittedAt)).toMatchObject({ trashed: 1 });
    expect(await w.pageIn(w.client)).toBeNull();
    for (const v of await db().select({ markdown: versions.markdown }).from(versions).where(eq(versions.pageId, page.id))) expect(v.markdown ?? "").not.toContain("Ship on Friday.");
    // Nothing held: refused as before, and nothing kept.
    const fresh = await world();
    expect(await receiveArctic(db(), fresh.privately())).toEqual({ ok: false, status: 400, error: "not_exportable" });
    expect(await fresh.call()).toBeNull();
  });
});

describe("one call at a time (H3 review)", () => {
  it("a not-shared call the manager no longer asks for is withdrawn and forgotten by its filing, never filed", async () => {
    const w = await world();
    await setOrgBrain(db(), w.admin, "listen", { options: { calls: "matched" } });
    await receiveArctic(db(), w.privately());
    // As if the push was taken just as the admin switched back, and the switch did not see it.
    await db().update(brainSettings).set({ options: { calls: "shared" } }).where(and(eq(brainSettings.organisationId, w.organisationId), eq(brainSettings.capability, "listen")));
    expect(await fileCall(db(), w.organisationId, ID, w.deps(w.northwind))).toEqual({ status: "skipped", why: "not-asked" });
    expect(await w.call()).toMatchObject({ status: "withdrawn" });
    expect(await w.pageIn(w.client)).toBeNull();
  });

  it("switching back withdraws a waiting private call too, so a filing already running finds no row to file and the forgetting finds its page", async () => {
    const w = await world();
    await setOrgBrain(db(), w.admin, "listen", { options: { calls: "matched" } });
    await receiveArctic(db(), w.privately());
    await setOrgBrain(db(), w.admin, "listen", { options: { calls: "shared" } });
    expect(await w.call()).toMatchObject({ status: "withdrawn", payload: null });
    expect(await w.jobs("library.deliver.brain.forget")).toHaveLength(1);
  });

  it("two filings of one call, or a filing and a forgetting, never overlap: one page, and none once forgotten", async () => {
    const w = await world();
    await receiveArctic(db(), w.meeting());
    const both = await Promise.all([fileCall(db(), w.organisationId, ID, w.deps(w.northwind)), fileCall(db(), w.organisationId, ID, w.deps(w.northwind))]);
    expect(both.map((o) => o.status).sort()).toEqual(["filed", "skipped"]);
    expect(await db().select().from(pages).where(and(eq(pages.spaceId, w.client), eq(pages.key, callKey(ID))))).toHaveLength(1);
    expect(await db().select().from(brainCallPages).where(eq(brainCallPages.organisationId, w.organisationId))).toHaveLength(1);

    // A newer push and its deletion arriving together: whichever order the lock gives them, nothing of the call is left.
    const other = await world();
    await receiveArctic(db(), other.meeting());
    await Promise.all([
      fileCall(db(), other.organisationId, ID, other.deps(other.northwind)),
      (async () => {
        await receiveArctic(db(), buildMeetingDeleted({ orgId: other.organisationId, meetingId: ID, emittedAt: "2026-11-05T09:00:00.000Z" }));
        await forgetCall(db(), other.organisationId, ID, "2026-11-05T09:00:00.000Z");
      })(),
    ]);
    // A filing that ran first left a page the forgetting then took; one that ran second found the call withdrawn.
    expect(await other.pageIn(other.client)).toBeNull();
    expect(await db().select().from(brainCallPages).where(eq(brainCallPages.organisationId, other.organisationId))).toEqual([]);
  });
});

describe("a briefing that copied a call (H3 review)", () => {
  it("keeps none of its lines once Arctic redacts them, deletes the call, or the manager stops asking for private calls", async () => {
    const w = await world();
    await receiveArctic(db(), w.meeting());
    await fileCall(db(), w.organisationId, ID, w.deps(w.northwind));
    await briefWithAi({ organisationId: w.organisationId, spaceId: w.client, meeting: null, slot: "h3:1" });
    const [briefing] = await db().select().from(pages).where(and(eq(pages.spaceId, w.client), eq(pages.key, "briefings/latest")));
    const texts = async () => (await db().select({ markdown: versions.markdown }).from(versions).where(eq(versions.pageId, briefing!.id))).map((v) => v.markdown ?? "").join("\n");
    expect(await texts()).toContain("Decided: Ship on Friday");
    expect(await texts()).toContain("Write the notes");
    // Arctic's owner redacts the decision: it leaves the briefing's every version too.
    await receiveArctic(db(), w.meeting({ summary: { tldr: "Plans for the week.", decisions: [], actionItems: [{ text: "Write the notes.", owner: "Sam" }], topics: ["Planning"] }, emittedAt: "2026-11-04T12:00:00.000Z" }));
    await fileCall(db(), w.organisationId, ID, w.deps(w.northwind));
    expect(await texts()).not.toContain("Ship on Friday");
    // Deleted in Arctic: what is left of it leaves too, its title among it.
    await receiveArctic(db(), buildMeetingDeleted({ orgId: w.organisationId, meetingId: ID, emittedAt: "2026-11-05T09:00:00.000Z" }));
    await forgetCall(db(), w.organisationId, ID, "2026-11-05T09:00:00.000Z");
    expect(await texts()).not.toContain("Write the notes");
    expect(await texts()).not.toContain("Weekly sync, 4 Nov 2026");

    // A private call, briefed, then the admin switches back to shared calls only: "removes the notes of those calls".
    const p = await world();
    await setOrgBrain(db(), p.admin, "listen", { options: { calls: "matched" } });
    await receiveArctic(db(), p.privately());
    await fileCall(db(), p.organisationId, ID, p.deps(p.northwind));
    await briefWithAi({ organisationId: p.organisationId, spaceId: p.client, meeting: null, slot: "h3:2" });
    const [pb] = await db().select().from(pages).where(and(eq(pages.spaceId, p.client), eq(pages.key, "briefings/latest")));
    const ptexts = async () => (await db().select({ markdown: versions.markdown }).from(versions).where(eq(versions.pageId, pb!.id))).map((v) => v.markdown ?? "").join("\n");
    expect(await ptexts()).toContain("Ship on Friday");
    await setOrgBrain(db(), p.admin, "listen", { options: { calls: "shared" } });
    const [job] = await p.jobs("library.deliver.brain.forget");
    const jp = job!.payload as { meetingId: string; emittedAt: string };
    await forgetCall(db(), p.organisationId, jp.meetingId, jp.emittedAt);
    expect(await ptexts()).not.toContain("Ship on Friday");
    expect(await ptexts()).not.toContain("Write the notes");
  });
});

describe("a briefing loses only the lines that cite a forgotten call (H3 second review)", () => {
  const ID2 = "m_8e4b3c2d1f0a";
  const latestOf = async (pageId: string) => (await db().select().from(versions).where(eq(versions.pageId, pageId)).orderBy(desc(versions.number)).limit(1))[0]!;
  const briefingIn = async (spaceId: string) => (await db().select().from(pages).where(and(eq(pages.spaceId, spaceId), eq(pages.key, "briefings/latest"))))[0]!;

  it("two calls that decided the same thing: the other call's line and a person's own sentence stay", async () => {
    const w = await world();
    const same = { tldr: "Plans.", decisions: ["Ship on Friday."], actionItems: [], topics: [] };
    await receiveArctic(db(), w.meeting({ summary: same }));
    await receiveArctic(db(), w.meeting({ meetingId: ID2, title: "Planning call", summary: same, sourceUrl: null }));
    await fileCall(db(), w.organisationId, ID, w.deps(w.northwind));
    await fileCall(db(), w.organisationId, ID2, w.deps(w.northwind));
    await briefWithAi({ organisationId: w.organisationId, spaceId: w.client, meeting: null, slot: "h3r:1" });
    const briefing = await briefingIn(w.client);
    const v1 = await latestOf(briefing.id);
    const mine = `${v1.markdown}\nOur own note: we Ship on Friday too, whatever happens.\n`;
    expect((await writePage({ actor: { id: w.userId, kind: "person" }, organisationId: w.organisationId, pageId: briefing.id, baseVersion: v1.number, markdown: mine, channel: "import", idempotencyKey: "h3r-mine" })).ok).toBe(true);

    await receiveArctic(db(), buildMeetingDeleted({ orgId: w.organisationId, meetingId: ID, emittedAt: "2026-11-05T09:00:00.000Z" }));
    await forgetCall(db(), w.organisationId, ID, "2026-11-05T09:00:00.000Z");
    const now = (await latestOf(briefing.id)).markdown ?? "";
    expect(now).not.toContain("Weekly sync");
    expect(now).toMatch(/Planning call, 4 Nov 2026, v1.*Decided: Ship on Friday/);
    expect(now).toContain("Our own note: we Ship on Friday too, whatever happens.");
    // The earlier version lost the forgotten call's line too, and only that line.
    const first = (await db().select().from(versions).where(and(eq(versions.pageId, briefing.id), eq(versions.number, v1.number))))[0]!.markdown ?? "";
    expect(first).not.toContain("Weekly sync");
    expect(first).toMatch(/Planning call, 4 Nov 2026, v1.*Decided: Ship on Friday/);
  });

  it("a three-letter decision takes nothing out of another word", async () => {
    const w = await world();
    await receiveArctic(db(), w.meeting({ summary: { tldr: "Agreed.", decisions: ["Yes."], actionItems: [], topics: [] } }));
    await fileCall(db(), w.organisationId, ID, w.deps(w.northwind));
    await briefWithAi({ organisationId: w.organisationId, spaceId: w.client, meeting: null, slot: "h3r:2" });
    const briefing = await briefingIn(w.client);
    const v1 = await latestOf(briefing.id);
    expect(v1.markdown).toContain("Decided: Yes");
    await writePage({ actor: { id: w.userId, kind: "person" }, organisationId: w.organisationId, pageId: briefing.id, baseVersion: v1.number, markdown: `${v1.markdown}\nYesterday they said Yes, and Yes again.\n`, channel: "import", idempotencyKey: "h3r-yes" });
    await receiveArctic(db(), buildMeetingDeleted({ orgId: w.organisationId, meetingId: ID, emittedAt: "2026-11-05T09:00:00.000Z" }));
    await forgetCall(db(), w.organisationId, ID, "2026-11-05T09:00:00.000Z");
    const now = (await latestOf(briefing.id)).markdown ?? "";
    expect(now).toContain("Yesterday they said Yes, and Yes again.");
    expect(now).not.toContain("Decided: Yes");
    expect(now).not.toContain("[removed]terday");
  });

  it("a briefing that never cited the call is not touched: no purge, no new epoch, its pins kept", async () => {
    const w = await world();
    // Briefed before any call was filed here: it cites none.
    await briefWithAi({ organisationId: w.organisationId, spaceId: w.client, meeting: null, slot: "h3r:3" });
    const briefing = await briefingIn(w.client);
    const v1 = await latestOf(briefing.id);
    const share = newId("shr");
    await db().insert(shares).values({ id: share, organisationId: w.organisationId, pageId: briefing.id, kind: "member", versionId: v1.id, userId: w.userId, createdBy: w.userId });
    const [stateBefore] = await db().select({ epoch: docState.epoch }).from(docState).where(eq(docState.pageId, briefing.id));
    await receiveArctic(db(), w.meeting());
    await fileCall(db(), w.organisationId, ID, w.deps(w.northwind));
    await receiveArctic(db(), buildMeetingDeleted({ orgId: w.organisationId, meetingId: ID, emittedAt: "2026-11-05T09:00:00.000Z" }));
    await forgetCall(db(), w.organisationId, ID, "2026-11-05T09:00:00.000Z");
    expect((await latestOf(briefing.id)).markdown).toBe(v1.markdown);
    const [stateAfter] = await db().select({ epoch: docState.epoch }).from(docState).where(eq(docState.pageId, briefing.id));
    expect(stateAfter?.epoch ?? null).toBe(stateBefore?.epoch ?? null);
    expect((await db().select({ withdrawnAt: shares.withdrawnAt }).from(shares).where(eq(shares.id, share)))[0]!.withdrawnAt).toBeNull();
    expect(await db().select().from(audit).where(and(eq(audit.subjectId, briefing.id), eq(audit.action, "purge")))).toEqual([]);
  });
});

describe("a briefing's purge reads citations, not words, and only the brain's lines (H3 third review)", () => {
  const ID2 = "m_8e4b3c2d1f0a";
  const latestOf = async (pageId: string) => (await db().select().from(versions).where(eq(versions.pageId, pageId)).orderBy(desc(versions.number)).limit(1))[0]!;
  const briefingIn = async (spaceId: string) => (await db().select().from(pages).where(and(eq(pages.spaceId, spaceId), eq(pages.key, "briefings/latest"))))[0]!;
  const brainOf = async (orgId: string) => {
    const id = await brainIdentity(db(), orgId, { env: STANDALONE, decide: allow });
    if (!id.ok) throw new Error("no identity");
    return id.userId;
  };

  it("a title test only for a line with no link, anchored where a citation starts: same-titled calls and a longer title stay", async () => {
    const w = await world();
    await receiveArctic(db(), w.meeting({ title: "Sync" }));
    await receiveArctic(db(), w.meeting({ meetingId: ID2, title: "Sync", sourceUrl: null }));
    await fileCall(db(), w.organisationId, ID, w.deps(w.northwind));
    await fileCall(db(), w.organisationId, ID2, w.deps(w.northwind));
    await briefWithAi({ organisationId: w.organisationId, spaceId: w.client, meeting: null, slot: "h3t:1" });
    const briefing = await briefingIn(w.client);
    const [b] = await db().select({ id: pages.id }).from(pages).where(and(eq(pages.spaceId, w.client), eq(pages.key, callKey(ID2))));
    const v1 = await latestOf(briefing.id);
    // Two calls of one title and one day: both lines linked, each to its own page.
    expect((v1.markdown!.match(/Sync, 4 Nov 2026, v1\]\(\/p\//g) ?? []).length).toBe(2);
    // The brain also wrote, unlinked, a line citing this call and one citing a longer title that ends the same way.
    const brain = await brainOf(w.organisationId);
    const extra = `${v1.markdown}\n- Sync, 4 Nov 2026, v1, 4 Nov 2026. Decided: Go.\n- Team Sync, 4 Nov 2026, v2, 4 Nov 2026. Decided: Wait.\n`;
    expect((await writePage({ actor: { id: brain, kind: "agent" }, organisationId: w.organisationId, pageId: briefing.id, baseVersion: v1.number, markdown: extra, channel: "mcp", idempotencyKey: "h3t-extra" })).ok).toBe(true);

    await receiveArctic(db(), buildMeetingDeleted({ orgId: w.organisationId, meetingId: ID, emittedAt: "2026-11-05T09:00:00.000Z" }));
    await forgetCall(db(), w.organisationId, ID, "2026-11-05T09:00:00.000Z");
    const now = (await latestOf(briefing.id)).markdown ?? "";
    expect(now).toContain(`/p/${b!.id}`);
    expect(now).toContain("Team Sync, 4 Nov 2026, v2, 4 Nov 2026. Decided: Wait.");
    expect(now).not.toContain("Decided: Go.");
    expect((now.match(/\/p\//g) ?? []).length).toBe(1);
  });

  it("a line a person wrote themselves that links the call stays, in every version; the brain's line about it goes", async () => {
    const w = await world();
    await receiveArctic(db(), w.meeting());
    await fileCall(db(), w.organisationId, ID, w.deps(w.northwind));
    const [callPage] = await db().select({ id: pages.id }).from(pages).where(and(eq(pages.spaceId, w.client), eq(pages.key, callKey(ID))));
    await briefWithAi({ organisationId: w.organisationId, spaceId: w.client, meeting: null, slot: "h3t:2" });
    const briefing = await briefingIn(w.client);
    const v1 = await latestOf(briefing.id);
    const mine = `- See [what we promised](/p/${callPage!.id}) before the next call.`;
    expect((await writePage({ actor: { id: w.userId, kind: "person" }, organisationId: w.organisationId, pageId: briefing.id, baseVersion: v1.number, markdown: `${v1.markdown}\n${mine}\n`, channel: "import", idempotencyKey: "h3t-mine" })).ok).toBe(true);
    await receiveArctic(db(), buildMeetingDeleted({ orgId: w.organisationId, meetingId: ID, emittedAt: "2026-11-05T09:00:00.000Z" }));
    await forgetCall(db(), w.organisationId, ID, "2026-11-05T09:00:00.000Z");
    const all = await db().select({ number: versions.number, markdown: versions.markdown }).from(versions).where(eq(versions.pageId, briefing.id)).orderBy(versions.number);
    expect(all.at(-1)!.markdown).toContain(mine);
    for (const v of all) expect(v.markdown ?? "").not.toContain("Decided: Ship on Friday");
  });

  it("a briefing still waiting for a person, a proposed page or a suggestion, that cites the call is withdrawn with its text", async () => {
    const w = await world();
    const [type] = await db().select({ id: spaceTypes.id }).from(spaceTypes).where(and(eq(spaceTypes.organisationId, w.organisationId), eq(spaceTypes.key, "clients")));
    await receiveArctic(db(), w.meeting());
    await fileCall(db(), w.organisationId, ID, w.deps(w.northwind));
    // From here the brain may only suggest in client spaces: a first briefing waits as a proposed page.
    await db().update(spaceTypes).set({ agents: "suggest" }).where(eq(spaceTypes.id, type!.id));
    await briefWithAi({ organisationId: w.organisationId, spaceId: w.client, meeting: null, slot: "h3t:3" });
    const [proposed] = await db().select().from(pageProposals).where(and(eq(pageProposals.spaceId, w.client), eq(pageProposals.pageKey, "briefings/latest"), eq(pageProposals.status, "open")));
    expect(proposed?.markdown).toContain("Ship on Friday");

    // Another space's briefing exists as a page; a later run there waits as a suggestion on it.
    const s2 = await world();
    const [type2] = await db().select({ id: spaceTypes.id }).from(spaceTypes).where(and(eq(spaceTypes.organisationId, s2.organisationId), eq(spaceTypes.key, "clients")));
    await receiveArctic(db(), s2.meeting());
    await fileCall(db(), s2.organisationId, ID, s2.deps(s2.northwind));
    await briefWithAi({ organisationId: s2.organisationId, spaceId: s2.client, meeting: null, slot: "h3t:4" });
    await receiveArctic(db(), s2.meeting({ meetingId: ID2, title: "Planning call", sourceUrl: null }));
    await fileCall(db(), s2.organisationId, ID2, s2.deps(s2.northwind));
    await db().update(spaceTypes).set({ agents: "suggest" }).where(eq(spaceTypes.id, type2!.id));
    await briefWithAi({ organisationId: s2.organisationId, spaceId: s2.client, meeting: null, slot: "h3t:5" }, new Date(Date.now() + 120_000));
    const page2 = await briefingIn(s2.client);
    const [suggestion] = await db().select().from(proposals).where(and(eq(proposals.pageId, page2.id), eq(proposals.status, "open")));
    expect(suggestion?.markdown).toContain("Planning call");

    for (const x of [w, s2]) {
      await receiveArctic(db(), buildMeetingDeleted({ orgId: x.organisationId, meetingId: ID, emittedAt: "2026-11-05T09:00:00.000Z" }));
      await forgetCall(db(), x.organisationId, ID, "2026-11-05T09:00:00.000Z");
    }
    expect((await db().select().from(pageProposals).where(eq(pageProposals.id, proposed!.id)))[0]).toMatchObject({ status: "withdrawn", markdown: null });
    expect((await db().select().from(proposals).where(eq(proposals.id, suggestion!.id)))[0]).toMatchObject({ status: "withdrawn", markdown: null, textRemovedAt: expect.any(Date) });
    for (const c of await db().select().from(proposalChanges).where(eq(proposalChanges.proposalId, suggestion!.id))) expect(c).toMatchObject({ baseMarkdown: null, proposedMarkdown: null });
  });
});

describe("the space for calls with no company", () => {
  it("files an internal call shared with the organisation there, linked to its call and to no company", async () => {
    const w = await world();
    const internal = w.meeting({ attendees: [{ email: "sam@example.test", name: "Sam", external: false }] });
    expect(await receiveArctic(db(), internal)).toEqual({ ok: true, outcome: "ignored" });
    await setOrgBrain(db(), w.admin, "listen", { options: { unmatchedSpaceId: w.team } });
    expect(await receiveArctic(db(), internal)).toEqual({ ok: true, outcome: "taken" });
    expect(await fileCall(db(), w.organisationId, ID, w.deps(w.northwind))).toMatchObject({ status: "filed", spaces: [w.team] });
    const page = (await w.pageIn(w.team))!;
    const [v] = await db().select({ markdown: versions.markdown }).from(versions).where(eq(versions.pageId, page.id));
    expect(v!.markdown).toContain(`meeting: "[[arctic:meeting/${ID}|Weekly sync]]"`);
    expect(v!.markdown).not.toContain("company:");
    expect(v!.markdown).toContain("Ship on Friday.");
    const [filed] = await db().select().from(brainCallPages).where(eq(brainCallPages.organisationId, w.organisationId));
    expect(filed).toMatchObject({ spaceId: w.team, companyId: null });
  });

  it("a call already waiting for want of a space is asked about again when one is named, and filed there before its days run out", async () => {
    const w = await world({ upgraded: true });
    await receiveArctic(db(), w.meeting());
    await fileCall(db(), w.organisationId, ID, w.deps(w.nospace));
    expect(await w.call()).toMatchObject({ status: "waiting", waitingFor: "no-client-space", waitingOn: { companies: [{ id: "cmp_harbour", name: "Harbour Freight" }] } });
    const reasons = await waitingReasons(db(), w.admin, { space: "client space" });
    // The setting that would place it in its own company's space (H3b); the space for calls with no company is named too.
    expect(reasons).toEqual([
      expect.objectContaining({ reason: "no-client-space", count: 1, fix: expect.objectContaining({ setting: "makeSpaces", companies: [{ id: "cmp_harbour", name: "Harbour Freight", calls: 1 }] }) }),
    ]);
    expect(reasons[0]!.wouldPlace).toContain("a space named for calls with no company");
    expect(reasons[0]!.waitsFor).toContain("Harbour Freight");
    expect(reasons[0]!.forgetFrom).toBeInstanceOf(Date);

    await setOrgBrain(db(), w.admin, "listen", { options: { unmatchedSpaceId: w.team } });
    const asked = await db().select().from(jobOutbox).where(and(eq(jobOutbox.kind, "library.deliver.brain.listen"), like(jobOutbox.idempotencyKey, `%:${w.organisationId}:${ID}:%:changed:%`)));
    expect(asked).toHaveLength(1);
    expect(await fileCall(db(), w.organisationId, ID, w.deps(w.nospace))).toMatchObject({ status: "filed", spaces: [w.team] });
    expect(await w.call()).toMatchObject({ status: "placed", forgetAt: null, waitingOn: null });
    expect(await waitingReasons(db(), w.admin, { space: "client space" })).toEqual([]);
  });

  it("a call no longer shared with the organisation leaves that space, and one left on no page waits again, to be forgotten", async () => {
    const w = await world();
    await setOrgBrain(db(), w.admin, "listen", { options: { calls: "matched", unmatchedSpaceId: w.team } });
    await receiveArctic(db(), w.meeting());
    await fileCall(db(), w.organisationId, ID, w.deps(w.nospace));
    expect(await w.pageIn(w.team)).not.toBeNull();
    expect(await w.call()).toMatchObject({ status: "placed", forgetAt: null });
    // The same notes, made private in Arctic: taken again, and taken out of the space for calls with no company.
    expect(await receiveArctic(db(), w.privately({ emittedAt: "2026-11-04T12:00:00.000Z" }))).toEqual({ ok: true, outcome: "taken" });
    expect(await fileCall(db(), w.organisationId, ID, w.deps(w.nospace))).toEqual({ status: "waiting", waitingFor: "no-client-space" });
    expect(await w.pageIn(w.team)).toBeNull();
    // On no page now, it is not left placed: it waits, asked about again and shown as waiting, and is forgotten after its days.
    const held = (await w.call())!;
    expect(held).toMatchObject({ status: "waiting", waitingFor: "no-client-space" });
    expect(held.forgetAt!.getTime()).toBeGreaterThan(Date.now() + 13 * 86_400_000);
    expect(held.placeAfter).not.toBeNull();
    expect(await db().select().from(brainCallPages).where(eq(brainCallPages.organisationId, w.organisationId))).toEqual([]);
    expect((await waitingReasons(db(), w.admin, { space: "client space" })).map((r) => [r.reason, r.count])).toEqual([["no-client-space", 1]]);
    await sweepCalls(db(), new Date(Date.now() + 15 * 86_400_000));
    expect(await w.call()).toBeNull();
  });

  it("is a shared space the manager can open: never a personal space, a mirror or another organisation's", async () => {
    const w = await world();
    const other = await seedDocPage();
    await expect(setOrgBrain(db(), w.admin, "listen", { options: { unmatchedSpaceId: other.spaceId } })).rejects.toThrow(/not one you can open/);
    await expect(setOrgBrain(db(), w.admin, "listen", { options: { unmatchedSpaceId: "Company" } })).rejects.toThrow(/space's id/);
    await expect(setOrgBrain(db(), w.admin, "listen", { options: { calls: "everything" } })).rejects.toThrow(/"shared" or "matched"/);
    const personal = newId("spc");
    await db().insert(spaces).values({ id: personal, organisationId: w.organisationId, kind: "personal", typeId: null, ownerId: w.userId, slug: `me-${personal.slice(4).toLowerCase()}`, name: "Mine", visibility: "private", createdBy: w.userId, createdChannel: "editor" });
    await db().insert(spaceMembers).values({ organisationId: w.organisationId, spaceId: personal, userId: w.userId, spaceRight: "manage" });
    await expect(setOrgBrain(db(), w.admin, "listen", { options: { unmatchedSpaceId: personal } })).rejects.toThrow(/shared space/);
  });

  it("is one the brain's agent can file in: a call it cannot file waits saying so and what would place it, and one it may suggest in is a proposed page (H3 review)", async () => {
    const w = await world();
    expect((await brainIdentity(db(), w.organisationId, { env: STANDALONE, decide: allow })).ok).toBe(true);
    await setOrgBrain(db(), w.admin, "listen", { options: { unmatchedSpaceId: w.team } });
    // Afterwards, as on production: the team type lets AI only suggest, the space's managers let AI edits save at once,
    // and (here) only its editors suggest. The agent, no member, reads it as everyone in the organisation does.
    const [team] = await db().select({ typeId: spaces.typeId }).from(spaces).where(eq(spaces.id, w.team));
    await db().update(spaceTypes).set({ agents: "suggest" }).where(eq(spaceTypes.id, team!.typeId!));
    await db().update(spaces).set({ aiWritesDirectly: true, suggestionsFrom: "editors" }).where(eq(spaces.id, w.team));

    await receiveArctic(db(), w.meeting({ attendees: [{ email: "sam@example.test", name: "Sam", external: false }] }));
    expect(await fileCall(db(), w.organisationId, ID, w.deps(w.northwind))).toMatchObject({ status: "filed", spaces: [], notFiled: [{ spaceId: w.team, why: "no-right" }] });
    expect(await w.call()).toMatchObject({ status: "waiting", waitingFor: "no-right", waitingOn: { spaces: [w.team] } });
    expect(await waitingReasons(db(), w.admin, { space: "client space" })).toEqual([
      expect.objectContaining({
        reason: "no-right",
        waitsFor: "The brain's agent can read its space but may neither write nor suggest there.",
        wouldPlace: "A manager of that space adding the brain's agent as a member who can edit (its settings, Members), or letting readers suggest there: it is tried again within six hours.",
        fix: expect.objectContaining({ setting: null, spaces: [{ id: w.team, name: "Team", slug: "team", calls: 1 }] }),
      }),
    ]);
    // Saved again as it is (Settings, Brain posts it with every save), it is left alone (H7 review). Named afresh now,
    // it is refused, saying why, what would let it and who can (Settings, Brain and set_brain alike).
    expect(await setOrgBrain(db(), w.admin, "listen", { options: { unmatchedSpaceId: w.team } })).toBe(false);
    await setOrgBrain(db(), w.admin, "listen", { options: { unmatchedSpaceId: null } });
    await expect(setOrgBrain(db(), w.admin, "listen", { options: { unmatchedSpaceId: w.team } })).rejects.toMatchObject({
      message:
        "Calls with no company cannot go to Team. The brain's agent can read Team but may neither write nor suggest there. A manager of Team adds the brain's agent as a member who can edit (the space's settings, Members), or lets readers suggest there.",
      who: "space-managers",
      spaceId: w.team,
    });

    // Readers may suggest again: the agent cannot write there, so the call is a proposed page, not refused as a write.
    await db().update(spaces).set({ suggestionsFrom: "readers" }).where(eq(spaces.id, w.team));
    await setOrgBrain(db(), w.admin, "listen", { options: { unmatchedSpaceId: w.team } });
    expect(await fileCall(db(), w.organisationId, ID, w.deps(w.northwind))).toMatchObject({ status: "filed", spaces: [w.team] });
    expect(await w.pageIn(w.team)).toBeNull();
    expect(await db().select({ id: pageProposals.id }).from(pageProposals).where(and(eq(pageProposals.spaceId, w.team), eq(pageProposals.pageKey, callKey(ID))))).toHaveLength(1);
    expect(await w.call()).toMatchObject({ status: "placed", waitingFor: null });
  });
});

describe("a briefing waits for AI", () => {
  it("writes no page while AI is off, or Admin is connected and holds no AI key, and never starts a run", async () => {
    const w = await world();
    await receiveArctic(db(), w.meeting());
    await fileCall(db(), w.organisationId, ID, w.deps(w.northwind));
    await brainIdentity(db(), w.organisationId, { env: STANDALONE, decide: allow });
    const noKey = (async (url: string, init: RequestInit) =>
      String(url).endsWith("/api/llm/status")
        ? Response.json({
            v: 1,
            limit: { allowed: true },
            limits: { enabled: true, dailyCallLimit: 1000, dailyCalls: 0, monthlySpendLimitUsd: null, monthlySpendUsd: 0, configured: false },
            tiers: [{ tier: "fast", model: "m", configured: false }, { tier: "best", model: "m", configured: false }],
            transcription: [],
          })
        : gw.fetchImpl(url, init)) as typeof fetch;
    forgetGatewayStatus();
    try {
      const keyless = await briefSpace(db(), { organisationId: w.organisationId, spaceId: w.client, meeting: null, slot: "w:1" }, { env: gw.env(), fetchImpl: noKey, decide: allow });
      expect(keyless).toMatchObject({ status: "skipped", why: "ai-off" });
      const off = await briefSpace(db(), { organisationId: w.organisationId, spaceId: w.client, meeting: null, slot: "w:2" }, { env: STANDALONE, decide: allow });
      expect(off).toMatchObject({ status: "skipped", why: "ai-off" });
    } finally {
      forgetGatewayStatus();
    }
    expect(await db().select().from(pages).where(and(eq(pages.spaceId, w.client), eq(pages.key, "briefings/latest")))).toEqual([]);
  });
});
