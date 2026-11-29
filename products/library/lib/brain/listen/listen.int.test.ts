import { buildMeetingDeleted, buildMeetingEnhanced, type MeetingEnhancedInput } from "@codefox/shared/contracts/events.ts";
import { SIGNATURE_HEADER, signBody } from "@codefox/shared/contracts/hmac.ts";
import type { FennecPlacementAnswer } from "@codefox/shared/contracts/library-fennec.ts";
import { and, eq, isNull, sql } from "drizzle-orm";
import { describe, expect, it, vi } from "vitest";
import { parseEnv } from "@/lib/config/env";
import { getDb } from "@/lib/db/client";
import { brainCallPages, brainCalls, jobOutbox, pageProposals, pages, proposalChanges, proposals, spaceMembers, spaces, spaceTypes, untrustedSources, users, versions } from "@/lib/db/schema";
import { newId } from "@/lib/ids";
import { decideChanges } from "@/lib/proposals/accept";
import { acceptPageProposal } from "@/lib/proposals/new-page";
import { search } from "@/lib/search/query";
import { seedDocPage } from "@/lib/test/factories";
import { writePage } from "@/lib/write/write";
import { POST } from "@/app/api/suite/arctic/route";
import { brainIdentity, setBrainIdentity } from "../identity";
import { setOrgBrain, setSpaceBrain } from "../settings";
import { fileCall, type ListenDeps } from "./file";
import { forgetCall } from "./forget";
import { receiveArctic } from "./receive";
import { callKey, CALLS_FOLDER_KEY } from "./render";
import { sweepCalls } from "./sweep";

const SECRET = vi.hoisted(() => {
  const s = "arctic-library-test-secret-of-at-least-32-chars";
  process.env.LIBRARY_ARCTIC_SECRET = s;
  return s;
});

/**
 * The listener (B2): a call Arctic shared with the organisation becomes a page in its client's space, linked to the
 * deal, written as the brain's identity and marked as outside text; a later push updates it, keeps a person's lines
 * and forgets what Arctic took away; a deletion forgets it all. Fennec's placement is a stand-in here (its own side is
 * tested in Fennec), and so is the absence of Admin.
 */

const db = () => getDb();
const STANDALONE = parseEnv({ DATABASE_URL: process.env.DATABASE_URL ?? "postgres://x/library_test", BASE_URL: "http://127.0.0.1:3480", APP_SECRET: "a-secret-of-at-least-thirty-two-characters" });
const allow = async () => ({ allow: true, wouldDeny: false, reason: null });

async function world(opts: { reach?: "write" | "suggest" | "read" } = {}) {
  const s = await seedDocPage();
  const [type] = await db().select({ id: spaceTypes.id }).from(spaceTypes).where(and(eq(spaceTypes.organisationId, s.organisationId), eq(spaceTypes.key, "clients")));
  if (opts.reach) await db().update(spaceTypes).set({ agents: opts.reach }).where(eq(spaceTypes.id, type!.id));
  const client = newId("spc");
  await db().insert(spaces).values({ id: client, organisationId: s.organisationId, kind: "shared", typeId: type!.id, slug: `northwind-${client.slice(4).toLowerCase()}`, name: "Northwind", visibility: "org", createdBy: s.userId, createdChannel: "editor", linkedRecordId: "cmp_northwind" });
  await db().insert(spaceMembers).values({ organisationId: s.organisationId, spaceId: client, userId: s.userId, spaceRight: "manage" });
  const answer: FennecPlacementAnswer = { companies: [{ id: "cmp_northwind", name: "Northwind", deal: { id: "dl_renewal", title: "Northwind renewal", stage: "Proposal" } }] };
  const deps: ListenDeps = { env: STANDALONE, decide: allow, place: async () => ({ ok: true, answer }) };
  const meeting = (over: Partial<MeetingEnhancedInput> = {}) =>
    buildMeetingEnhanced({
      orgId: s.organisationId,
      meetingId: "m_0a1b2c3d4e5f",
      title: "Quarterly review",
      sourceUrl: "https://meet.example.test/?meeting=m_0a1b2c3d4e5f",
      startedAt: "2026-11-04T10:00:00.000Z",
      durationSec: 1800,
      attendees: [
        { email: "ana@northwind.example", name: "Ana Lopez", external: true },
        { email: "admin@example.test", name: "Sam Seller", external: false },
      ],
      summary: { tldr: "Northwind wants the renewal by December.", decisions: ["Move the start to January.", "Keep the current scope."], actionItems: [{ text: "Send the revised plan.", owner: "Sam" }], topics: ["Renewal timing"] },
      transcript: "Ana: the whole transcript, which must never reach Library.",
      notes: "## Context\n\nThey are hiring a new lead.",
      visibility: "org",
      emittedAt: "2026-11-04T11:00:00.000Z",
      ...over,
    });
  const page = async () => {
    const [row] = await db().select().from(pages).where(and(eq(pages.spaceId, client), eq(pages.key, callKey("m_0a1b2c3d4e5f")), isNull(pages.trashedAt)));
    return row ?? null;
  };
  const texts = async (pageId: string) => (await db().select({ markdown: versions.markdown }).from(versions).where(eq(versions.pageId, pageId)).orderBy(versions.number)).map((v) => v.markdown ?? "");
  return { ...s, client, deps, meeting, page, texts, admin: { id: s.userId, organisationId: s.organisationId, role: "admin" as const } };
}

const signed = (body: string) => new Request("http://127.0.0.1/api/suite/arctic", { method: "POST", body, headers: { "content-type": "application/json", [SIGNATURE_HEADER]: signBody(body, SECRET) } });

describe("the door Arctic sends to", () => {
  it("takes a signed call, refuses a bad signature and an unknown organisation, and keeps no transcript", async () => {
    const w = await world();
    const body = JSON.stringify(w.meeting());
    expect((await POST(new Request("http://127.0.0.1/api/suite/arctic", { method: "POST", body, headers: { [SIGNATURE_HEADER]: signBody(body, "another-secret-of-at-least-32-characters") } }))).status).toBe(401);
    const res = await POST(signed(body));
    expect(await res.json()).toEqual({ outcome: "taken" });
    expect(await (await POST(signed(body))).json()).toEqual({ outcome: "duplicate" });
    const stranger = JSON.stringify(w.meeting({ orgId: "org_nobody_test" }));
    expect((await POST(signed(stranger))).status).toBe(403);
    const [call] = await db().select().from(brainCalls).where(eq(brainCalls.organisationId, w.organisationId));
    expect(JSON.stringify(call!.payload)).not.toContain("whole transcript");
    expect(call!.payload).not.toHaveProperty("transcript");
    expect(call!.payload).not.toHaveProperty("segments");
    const jobs = await db().select({ kind: jobOutbox.kind }).from(jobOutbox).where(sql`${jobOutbox.payload}->>'organisationId' = ${w.organisationId}`);
    expect(jobs.map((j) => j.kind)).toEqual(["library.deliver.brain.listen"]);
  });

  it("keeps nothing while call notes are off, or for a call with nobody from outside, and an older push changes nothing", async () => {
    const w = await world();
    await setOrgBrain(db(), w.admin, "listen", { on: false });
    expect(await receiveArctic(db(), w.meeting())).toEqual({ ok: true, outcome: "ignored" });
    await setOrgBrain(db(), w.admin, "listen", { on: true });
    expect(await receiveArctic(db(), w.meeting({ attendees: [{ email: "admin@example.test", external: false }] }))).toEqual({ ok: true, outcome: "ignored" });
    expect(await db().select().from(brainCalls).where(eq(brainCalls.organisationId, w.organisationId))).toEqual([]);
    expect(await receiveArctic(db(), w.meeting())).toEqual({ ok: true, outcome: "taken" });
    expect(await receiveArctic(db(), w.meeting({ emittedAt: "2026-11-04T10:30:00.000Z", title: "Older" }))).toEqual({ ok: true, outcome: "stale" });
  });
});

describe("filing a call", () => {
  it("on a fresh install, with nobody switching anything on, files a linked page in the client's space", async () => {
    const w = await world();
    await receiveArctic(db(), w.meeting());
    const out = await fileCall(db(), w.organisationId, "m_0a1b2c3d4e5f", w.deps);
    expect(out).toMatchObject({ status: "filed", spaces: [w.client] });
    const page = (await w.page())!;
    expect(page.title).toBe("Quarterly review, 4 Nov 2026");
    const [folder] = await db().select().from(pages).where(and(eq(pages.spaceId, w.client), eq(pages.key, CALLS_FOLDER_KEY)));
    expect(page.parentId).toBe(folder!.id);
    expect(folder!.title).toBe("Calls");
    const [v] = await db().select().from(versions).where(eq(versions.pageId, page.id));
    const identity = await brainIdentity(db(), w.organisationId, { env: STANDALONE, decide: allow });
    expect(v).toMatchObject({ channel: "mcp", authorIds: [identity.ok ? identity.userId : "?"] });
    expect(v!.mcpSessionId).toBe((out as { runId: string }).runId);
    expect(v!.markdown).toContain('meeting: "[[arctic:meeting/m_0a1b2c3d4e5f|Quarterly review]]"');
    expect(v!.markdown).toContain('company: "[[fennec:company/cmp_northwind|Northwind]]"');
    expect(v!.markdown).toContain('deal: "[[fennec:deal/dl_renewal|Northwind renewal]]"');
    for (const line of ["Northwind wants the renewal by December.", "- Move the start to January.", "- Send the revised plan. (Sam)", "### Context", "- Ana Lopez, outside", "[Open the call in Arctic]"]) expect(v!.markdown).toContain(line);
    expect(v!.markdown).not.toContain("transcript, which");
    const [mark] = await db().select().from(untrustedSources).where(eq(untrustedSources.versionId, v!.id));
    expect(mark?.source).toBe("transcript");
    // The same push again files nothing more.
    await fileCall(db(), w.organisationId, "m_0a1b2c3d4e5f", w.deps);
    expect(await db().select().from(pages).where(and(eq(pages.spaceId, w.client), eq(pages.key, callKey("m_0a1b2c3d4e5f"))))).toHaveLength(1);
    expect(await w.texts(page.id)).toHaveLength(1);
  });

  it("files a proposed page where the type lets AI only suggest, and nothing where it only reads or the space is off", async () => {
    const suggest = await world({ reach: "suggest" });
    await receiveArctic(db(), suggest.meeting());
    await fileCall(db(), suggest.organisationId, "m_0a1b2c3d4e5f", suggest.deps);
    expect(await suggest.page()).toBeNull();
    const [proposed] = await db().select().from(pageProposals).where(eq(pageProposals.spaceId, suggest.client));
    expect(proposed).toMatchObject({ status: "open", pageKey: callKey("m_0a1b2c3d4e5f"), title: "Quarterly review, 4 Nov 2026" });

    const read = await world({ reach: "read" });
    await receiveArctic(db(), read.meeting());
    expect(await fileCall(db(), read.organisationId, "m_0a1b2c3d4e5f", read.deps)).toMatchObject({ status: "filed", spaces: [], notFiled: [{ why: "read-only" }] });

    const off = await world();
    await setSpaceBrain(db(), off.admin, off.client, "listen", false);
    await receiveArctic(db(), off.meeting());
    expect(await fileCall(db(), off.organisationId, "m_0a1b2c3d4e5f", off.deps)).toEqual({ status: "waiting", waitingFor: "space-off" });
    expect(await off.page()).toBeNull();
  });

  it("waits without a client, and a waiting call is forgotten after its days", async () => {
    const w = await world();
    await receiveArctic(db(), w.meeting());
    const nobody: ListenDeps = { ...w.deps, place: async () => ({ ok: true, answer: { companies: [] } }) };
    expect(await fileCall(db(), w.organisationId, "m_0a1b2c3d4e5f", nobody)).toEqual({ status: "waiting", waitingFor: "no-client" });
    const noFennec: ListenDeps = { ...w.deps, place: async () => ({ ok: false, why: "not_configured" }) };
    expect(await fileCall(db(), w.organisationId, "m_0a1b2c3d4e5f", noFennec)).toEqual({ status: "waiting", waitingFor: "fennec" });
    await sweepCalls(db(), new Date(Date.now() + 15 * 86_400_000));
    expect(await db().select().from(brainCalls).where(eq(brainCalls.organisationId, w.organisationId))).toEqual([]);
  });

  it("with Admin and no agent named yet, the call waits for one", async () => {
    const w = await world();
    await receiveArctic(db(), w.meeting());
    const withAdmin = parseEnv({ ...Object.fromEntries(Object.entries(STANDALONE).map(([k, v]) => [k, String(v)])), CODEFOX_AUTH_ORIGIN: "http://admin.test", CODEFOX_AUTH_FEED_SECRET: "a-feed-secret-of-at-least-thirty-two-chars" });
    expect(await fileCall(db(), w.organisationId, "m_0a1b2c3d4e5f", { ...w.deps, env: withAdmin })).toEqual({ status: "waiting", waitingFor: "identity" });
    expect(await w.page()).toBeNull();
  });
});

describe("a later push and a deletion", () => {
  it("a redacted line leaves every version and the index, and a person's own line is kept", async () => {
    const w = await world();
    await receiveArctic(db(), w.meeting());
    await fileCall(db(), w.organisationId, "m_0a1b2c3d4e5f", w.deps);
    const page = (await w.page())!;
    // A person adds a line of their own.
    const [v1] = await w.texts(page.id);
    const mine = `${v1}\nOur own note: they liked the pilot.\n`;
    expect((await writePage({ actor: { id: w.userId, kind: "person" }, organisationId: w.organisationId, pageId: page.id, baseVersion: 1, markdown: mine, channel: "import", idempotencyKey: "mine-1" })).ok).toBe(true);
    // Arctic's owner redacts a decision: the next push lacks it.
    await receiveArctic(db(), w.meeting({ summary: { tldr: "Northwind wants the renewal by December.", decisions: ["Keep the current scope."], actionItems: [{ text: "Send the revised plan.", owner: "Sam" }], topics: ["Renewal timing"] }, emittedAt: "2026-11-04T12:00:00.000Z" }));
    await fileCall(db(), w.organisationId, "m_0a1b2c3d4e5f", w.deps);
    const all = await w.texts(page.id);
    expect(all.length).toBe(3);
    for (const text of all) expect(text).not.toContain("Move the start to January.");
    expect(all.at(-1)).toContain("Our own note: they liked the pilot.");
    expect(all.at(-1)).toContain("Keep the current scope.");
    expect((await search(db(), w.admin, "January")).total).toBe(0);
    expect((await search(db(), w.admin, "pilot")).total).toBe(1);
  });

  it("a redaction takes only the brain's lines from a version the brain merged a person's line into", async () => {
    const w = await world();
    await receiveArctic(db(), w.meeting());
    await fileCall(db(), w.organisationId, "m_0a1b2c3d4e5f", w.deps);
    const page = (await w.page())!;
    const note = "Our own note: call them in January.";
    const [first] = await w.texts(page.id);
    expect((await writePage({ actor: { id: w.userId, kind: "person" }, organisationId: w.organisationId, pageId: page.id, baseVersion: 1, markdown: first!.replace("## Action items", `${note}\n\n## Action items`), channel: "import", idempotencyKey: newId("job") })).ok).toBe(true);
    // Arctic's next push: the brain's version keeps the person's line.
    const summary = { tldr: "Northwind wants the renewal by December.", decisions: ["Move the start to January.", "Keep the current scope."], actionItems: [{ text: "Send the revised plan.", owner: "Sam" }], topics: ["Renewal timing", "A pilot in the spring."] };
    await receiveArctic(db(), w.meeting({ summary, emittedAt: "2026-11-04T12:00:00.000Z" }));
    await fileCall(db(), w.organisationId, "m_0a1b2c3d4e5f", w.deps);
    expect((await w.texts(page.id))[2]).toContain(note);
    // Then an Arctic owner redacts a decision: it goes from every version, and the person's line from none.
    await receiveArctic(db(), w.meeting({ summary: { ...summary, decisions: ["Keep the current scope."] }, emittedAt: "2026-11-04T13:00:00.000Z" }));
    await fileCall(db(), w.organisationId, "m_0a1b2c3d4e5f", w.deps);
    const all = await w.texts(page.id);
    for (const text of all) expect(text).not.toContain("Move the start to January.");
    expect(all.slice(1, 3).map((text) => text.includes(note))).toEqual([true, true]);
  });

  it("a redaction takes the brain's original line from history even after a person edited it away before the brain's last version", async () => {
    const w = await world();
    await receiveArctic(db(), w.meeting());
    await fileCall(db(), w.organisationId, "m_0a1b2c3d4e5f", w.deps);
    const page = (await w.page())!;
    // A person rewrites one of Arctic's decisions in their own words.
    const theirs = "Move the start to February, Ana said after the call.";
    const [first] = await w.texts(page.id);
    expect((await writePage({ actor: { id: w.userId, kind: "person" }, organisationId: w.organisationId, pageId: page.id, baseVersion: 1, markdown: first!.replace("Move the start to January.", theirs), channel: "import", idempotencyKey: newId("job") })).ok).toBe(true);
    // A changed push: the brain's merged version keeps the person's wording, and is the version it last filed.
    const summary = { tldr: "Northwind wants the renewal by December.", decisions: ["Move the start to January.", "Keep the current scope."], actionItems: [{ text: "Send the revised plan.", owner: "Sam" }], topics: ["Renewal timing", "A pilot in the spring."] };
    await receiveArctic(db(), w.meeting({ summary, emittedAt: "2026-11-04T12:00:00.000Z" }));
    await fileCall(db(), w.organisationId, "m_0a1b2c3d4e5f", w.deps);
    const merged = await w.texts(page.id);
    expect(merged).toHaveLength(3);
    expect(merged[2]).toContain(theirs);
    expect(merged[2]).not.toContain("Move the start to January.");
    // Arctic's owner redacts the decision: its original goes from version 1 too; the person's wording, and every line
    // the push still carries, stay.
    await receiveArctic(db(), w.meeting({ summary: { ...summary, decisions: ["Keep the current scope."] }, emittedAt: "2026-11-04T13:00:00.000Z" }));
    await fileCall(db(), w.organisationId, "m_0a1b2c3d4e5f", w.deps);
    const all = await w.texts(page.id);
    for (const text of all) expect(text).not.toContain("Move the start to January.");
    expect(all.slice(1, 3).map((text) => text.includes(theirs))).toEqual([true, true]);
    for (const text of all) for (const kept of ["Keep the current scope.", "Send the revised plan.", "Northwind wants the renewal by December."]) expect(text).toContain(kept);
    expect(all.slice(2).every((text) => text.includes("A pilot in the spring."))).toBe(true);
  });

  it("a redaction reaches a filed page even after call notes were switched off there and for the organisation", async () => {
    const w = await world();
    await receiveArctic(db(), w.meeting());
    await fileCall(db(), w.organisationId, "m_0a1b2c3d4e5f", w.deps);
    const page = (await w.page())!;
    await setSpaceBrain(db(), w.admin, w.client, "listen", false);
    await setOrgBrain(db(), w.admin, "listen", { on: false });
    expect(await receiveArctic(db(), w.meeting({ summary: { tldr: "Northwind wants the renewal by December.", decisions: ["Keep the current scope."], actionItems: [], topics: [] }, emittedAt: "2026-11-04T12:00:00.000Z" }))).toEqual({ ok: true, outcome: "taken" });
    await fileCall(db(), w.organisationId, "m_0a1b2c3d4e5f", w.deps);
    const all = await w.texts(page.id);
    expect(all).toHaveLength(1);
    expect(all[0]).not.toContain("Move the start to January.");
    expect(all[0]).not.toContain("Send the revised plan.");
    expect(all[0]).toContain("Keep the current scope.");
  });

  it("a deletion forgets every line Arctic wrote: a page only the brain wrote goes to the trash, a person's line survives", async () => {
    const w = await world();
    await receiveArctic(db(), w.meeting());
    await fileCall(db(), w.organisationId, "m_0a1b2c3d4e5f", w.deps);
    const page = (await w.page())!;
    await receiveArctic(db(), buildMeetingDeleted({ orgId: w.organisationId, meetingId: "m_0a1b2c3d4e5f", emittedAt: "2026-11-05T09:00:00.000Z" }));
    const done = await forgetCall(db(), w.organisationId, "m_0a1b2c3d4e5f", "2026-11-05T09:00:00.000Z");
    expect(done.trashed).toBe(1);
    for (const text of await w.texts(page.id)) {
      expect(text).not.toContain("Northwind wants the renewal");
      expect(text).not.toContain("Send the revised plan.");
    }
    const [call] = await db().select().from(brainCalls).where(eq(brainCalls.organisationId, w.organisationId));
    expect(call).toMatchObject({ status: "withdrawn", payload: null });
    expect(await db().select().from(brainCallPages).where(eq(brainCallPages.organisationId, w.organisationId))).toEqual([]);
    // A late, older push cannot bring it back.
    expect(await receiveArctic(db(), w.meeting())).toEqual({ ok: true, outcome: "stale" });

    const kept = await world();
    await receiveArctic(db(), kept.meeting());
    await fileCall(db(), kept.organisationId, "m_0a1b2c3d4e5f", kept.deps);
    const p2 = (await kept.page())!;
    const [first] = await kept.texts(p2.id);
    await writePage({ actor: { id: kept.userId, kind: "person" }, organisationId: kept.organisationId, pageId: p2.id, baseVersion: 1, markdown: `${first}\nOur own note: call them in January.\n`, channel: "import", idempotencyKey: "mine-2" });
    await receiveArctic(db(), buildMeetingDeleted({ orgId: kept.organisationId, meetingId: "m_0a1b2c3d4e5f", emittedAt: "2026-11-05T09:00:00.000Z" }));
    expect(await forgetCall(db(), kept.organisationId, "m_0a1b2c3d4e5f", "2026-11-05T09:00:00.000Z")).toMatchObject({ trashed: 0 });
    const left = await kept.texts(p2.id);
    expect(left.at(-1)).toContain("Our own note: call them in January.");
    for (const text of left) expect(text).not.toContain("Northwind wants the renewal");
  });

  it("a deletion keeps a person's line that the brain's next version carried, written or accepted: only lines first written by the brain go", async () => {
    const note = "Our own note: call them in January.";
    const later = { summary: { tldr: "Northwind wants the renewal by December.", decisions: ["Move the start to January.", "Keep the current scope."], actionItems: [{ text: "Send the revised plan.", owner: "Sam" }], topics: ["Renewal timing", "A pilot in the spring."] }, emittedAt: "2026-11-04T12:00:00.000Z" };
    // Where AI writes, the brain's next version is its own; where it only suggests, a person accepts the brain's proposal.
    for (const reach of ["write", "suggest"] as const) {
      const w = await world({ reach });
      const person = { id: w.userId, kind: "person" as const };
      await receiveArctic(db(), w.meeting());
      await fileCall(db(), w.organisationId, "m_0a1b2c3d4e5f", w.deps);
      if (reach === "suggest") {
        const [proposed] = await db().select().from(pageProposals).where(eq(pageProposals.spaceId, w.client));
        expect(await acceptPageProposal({ viewer: w.admin, proposalId: proposed!.id })).toMatchObject({ ok: true });
      }
      const page = (await w.page())!;
      // A person adds a line of their own among Arctic's.
      const [first] = await w.texts(page.id);
      expect((await writePage({ actor: person, organisationId: w.organisationId, pageId: page.id, baseVersion: 1, markdown: first!.replace("## Action items", `${note}\n\n## Action items`), channel: "import", idempotencyKey: newId("job") })).ok).toBe(true);
      // Arctic sends updated notes: the brain's next version keeps the person's line.
      await receiveArctic(db(), w.meeting(later));
      await fileCall(db(), w.organisationId, "m_0a1b2c3d4e5f", w.deps);
      if (reach === "suggest") {
        const [suggested] = await db().select().from(proposals).where(and(eq(proposals.pageId, page.id), eq(proposals.status, "open")));
        const changes = await db().select().from(proposalChanges).where(eq(proposalChanges.proposalId, suggested!.id));
        expect(await decideChanges({ actor: person, organisationId: w.organisationId, proposalId: suggested!.id, decisions: changes.map((c) => ({ number: c.number, hash: c.hash, decision: "accept" as const })) })).toMatchObject({ ok: true });
      }
      const before = await w.texts(page.id);
      expect(before).toHaveLength(3);
      expect(before[2]).toContain(note);
      expect(before[2]).toContain("A pilot in the spring.");
      // Arctic deletes the call: the brain's lines go from every version, the person's line stays, and so does the page.
      await receiveArctic(db(), buildMeetingDeleted({ orgId: w.organisationId, meetingId: "m_0a1b2c3d4e5f", emittedAt: "2026-11-05T09:00:00.000Z" }));
      expect(await forgetCall(db(), w.organisationId, "m_0a1b2c3d4e5f", "2026-11-05T09:00:00.000Z")).toMatchObject({ trashed: 0 });
      expect(await w.page()).not.toBeNull();
      const after = await w.texts(page.id);
      expect(after.slice(1).map((text) => text.includes(note))).toEqual([true, true]);
      for (const text of after) for (const arctic of ["Northwind wants the renewal", "Move the start to January.", "Send the revised plan.", "A pilot in the spring."]) expect(text).not.toContain(arctic);
    }
  });

  it("a deletion still takes every line of a call page only the brain wrote, over several versions, and trashes it", async () => {
    const w = await world();
    await receiveArctic(db(), w.meeting());
    await fileCall(db(), w.organisationId, "m_0a1b2c3d4e5f", w.deps);
    const page = (await w.page())!;
    await receiveArctic(db(), w.meeting({ summary: { tldr: "Northwind wants the renewal by December.", decisions: ["Move the start to January.", "Keep the current scope."], actionItems: [{ text: "Send the revised plan.", owner: "Sam" }], topics: ["Renewal timing", "A pilot in the spring."] }, emittedAt: "2026-11-04T12:00:00.000Z" }));
    await fileCall(db(), w.organisationId, "m_0a1b2c3d4e5f", w.deps);
    expect(await w.texts(page.id)).toHaveLength(2);
    await receiveArctic(db(), buildMeetingDeleted({ orgId: w.organisationId, meetingId: "m_0a1b2c3d4e5f", emittedAt: "2026-11-05T09:00:00.000Z" }));
    expect(await forgetCall(db(), w.organisationId, "m_0a1b2c3d4e5f", "2026-11-05T09:00:00.000Z")).toMatchObject({ trashed: 1 });
    for (const text of await w.texts(page.id)) for (const arctic of ["Northwind wants the renewal", "Move the start to January.", "Send the revised plan.", "A pilot in the spring.", "They are hiring a new lead."]) expect(text).not.toContain(arctic);
  });

  it("a deletion forgets a call the brain filed as an agent it no longer acts as: a manager named another since", async () => {
    const w = await world();
    await receiveArctic(db(), w.meeting());
    await fileCall(db(), w.organisationId, "m_0a1b2c3d4e5f", w.deps);
    const page = (await w.page())!;
    const another = newId("usr");
    await db().insert(users).values({ id: another, organisationId: w.organisationId, kind: "agent", ownerUserId: w.userId, email: `agent-${another.slice(4).toLowerCase()}@agents.test`, name: "Another brain", role: "member" });
    expect(await setBrainIdentity(db(), w.admin, another)).toBe(true);
    await receiveArctic(db(), buildMeetingDeleted({ orgId: w.organisationId, meetingId: "m_0a1b2c3d4e5f", emittedAt: "2026-11-05T09:00:00.000Z" }));
    expect(await forgetCall(db(), w.organisationId, "m_0a1b2c3d4e5f", "2026-11-05T09:00:00.000Z")).toMatchObject({ trashed: 1 });
    for (const text of await w.texts(page.id)) {
      expect(text).not.toContain("Northwind wants the renewal");
      expect(text).not.toContain("Send the revised plan.");
    }
  });

  it("a deletion leaves what an agent the brain once acted as wrote later for its own person: its line stays, and the page is not trashed", async () => {
    const w = await world();
    await receiveArctic(db(), w.meeting());
    await fileCall(db(), w.organisationId, "m_0a1b2c3d4e5f", w.deps);
    const page = (await w.page())!;
    const brain = await brainIdentity(db(), w.organisationId, { env: STANDALONE, decide: allow });
    // Sam's own agent is named as the brain for a while, then the brain's agent is named back.
    const sam = newId("usr");
    await db().insert(users).values({ id: sam, organisationId: w.organisationId, kind: "agent", ownerUserId: w.userId, email: `agent-${sam.slice(4).toLowerCase()}@agents.test`, name: "Sam's agent", role: "member" });
    expect(await setBrainIdentity(db(), w.admin, sam)).toBe(true);
    expect(await setBrainIdentity(db(), w.admin, brain.ok ? brain.userId : "")).toBe(true);
    // Later, acting for Sam (its own MCP session, not a brain run), it adds a line to the call page.
    const [v1] = await db().select().from(versions).where(eq(versions.pageId, page.id));
    const note = "Sam's own note: ask Ana about a pilot.";
    const added = await writePage({ actor: { id: sam, kind: "agent" }, organisationId: w.organisationId, pageId: page.id, baseVersion: v1!.number, markdown: v1!.markdown!.replace("- Keep the current scope.", `- Keep the current scope.\n- ${note}`), channel: "mcp", mcpSessionId: "mcs_0123456789abcdef", idempotencyKey: newId("job") });
    expect(added.ok).toBe(true);
    await receiveArctic(db(), buildMeetingDeleted({ orgId: w.organisationId, meetingId: "m_0a1b2c3d4e5f", emittedAt: "2026-11-05T09:00:00.000Z" }));
    expect(await forgetCall(db(), w.organisationId, "m_0a1b2c3d4e5f", "2026-11-05T09:00:00.000Z")).toMatchObject({ trashed: 0 });
    const texts = await w.texts(page.id);
    expect(texts.at(-1)).toContain(note);
    for (const text of texts) expect(text).not.toContain("Northwind wants the renewal");
  });

  it("a member who cannot read the client space finds nothing of the call", async () => {
    const w = await world();
    await db().update(spaces).set({ visibility: "admins" }).where(eq(spaces.id, w.client));
    const identity = await brainIdentity(db(), w.organisationId, { env: STANDALONE, decide: allow });
    if (!identity.ok) throw new Error("no identity");
    // A manager let the brain in: the space is narrowed, so only a member row reaches it.
    await db().insert(spaceMembers).values({ organisationId: w.organisationId, spaceId: w.client, userId: identity.userId, spaceRight: "edit" });
    await receiveArctic(db(), w.meeting());
    await fileCall(db(), w.organisationId, "m_0a1b2c3d4e5f", w.deps);
    expect(await w.page()).not.toBeNull();
    const member = newId("usr");
    await db().insert(users).values({ id: member, organisationId: w.organisationId, email: `mo-${member.slice(4).toLowerCase()}@member.test`, name: "Mo Member", role: "member" });
    expect((await search(db(), w.admin, "renewal")).total).toBeGreaterThan(0);
    expect((await search(db(), { id: member, organisationId: w.organisationId, role: "member" }, "renewal")).total).toBe(0);
  });
});
