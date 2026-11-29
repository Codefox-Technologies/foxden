/**
 * Who may suggest (design §6.7, §8.3; docs/proposals.md): the space's `suggestions_from` (everyone who reads
 * it, or its editors), an agent identity under its own right, never on a mirrored page or a file, and a page
 * someone cannot read answers exactly as a missing one. With it, question 3's ruling on `save_page`: an AI's
 * write where AI only proposes becomes a proposal on an existing doc, and a new page stays refused.
 */
import { eq } from "drizzle-orm";
import { randomId } from "@codefox/shared/ids/index.ts";
import { afterAll, describe, expect, it, vi } from "vitest";
import { getDb } from "@/lib/db/client";
import { pages, spaces } from "@/lib/db/schema";
import { newId } from "@/lib/ids";
import { addPersonalSpace } from "@/lib/write/test-fixtures";
import { latest } from "@/lib/write/test-fixtures";
import { writeOrPropose, writePage } from "@/lib/write/write";
import { changeRows, collaboration, doc, propose, proposalRow, setting, suggest, clearNotices } from "./test-fixtures";
import { saveDraft, startSuggesting } from "./write";
import { aiSuggestsIn } from "@/lib/test/space-types";

vi.hoisted(() => {
  process.env.LIBRARY_OPEN_PROPOSALS_PER_PAGE = "2";
});

const CHANGED = doc("# Q4 pricing plan", "Price: 12 per seat.", "Scope: two sites.", "Support: email only.", "Onboarding: one call.", "Terms: net 30.");

afterAll(clearNotices);

describe("who may suggest", () => {
  it("lets everyone who reads the space suggest by default, and only its editors once its managers narrow it", async () => {
    const s = await setting();
    expect(await suggest(s, s.bea, CHANGED)).toMatchObject({ ok: true, changes: 1 });
    await collaboration(s.spaceId, { suggestionsFrom: "editors" });
    expect(await suggest(s, s.bea, CHANGED)).toMatchObject({ ok: false, reason: "forbidden", message: expect.stringMatching(/editors only/) });
    expect(await suggest(s, s.eve, CHANGED)).toMatchObject({ ok: true, changes: 1 });
  });

  it("holds an agent identity to its own right in the space", async () => {
    const s = await setting({ agentRight: "read" });
    expect(await propose(s, s.agent, CHANGED)).toMatchObject({ ok: true });
    await collaboration(s.spaceId, { suggestionsFrom: "editors" });
    expect(await propose(s, s.agent, CHANGED.replace("12", "13"))).toMatchObject({ ok: false, reason: "forbidden" });
  });

  it("refuses a mirrored page, a file, and answers a page someone cannot read as missing", async () => {
    const s = await setting();
    const outsider = await setting();
    expect(await propose(outsider, s.agent, CHANGED, { baseVersion: 1 })).toMatchObject({ ok: false, reason: "not-found" });
    // Someone else's personal space is not there at all for Bea.
    const own = await addPersonalSpace(s.org.id, s.cal.id);
    const privatePage = newId("pge");
    await getDb().insert(pages).values({ id: privatePage, organisationId: s.org.id, spaceId: own, sortKey: "a0", kind: "doc", title: "Cal's notes" });
    expect(await startSuggesting({ actor: s.bea, organisationId: s.org.id, pageId: privatePage })).toMatchObject({ ok: false, reason: "not-found" });

    const file = newId("pge");
    await getDb().insert(pages).values({ id: file, organisationId: s.org.id, spaceId: s.spaceId, sortKey: "a1", kind: "file", title: "deck.pdf" });
    expect(await startSuggesting({ actor: s.bea, organisationId: s.org.id, pageId: file })).toMatchObject({ ok: false, reason: "not-a-doc" });

    await getDb().update(spaces).set({ kind: "mirrored" }).where(eq(spaces.id, s.spaceId));
    expect(await suggest(s, s.bea, CHANGED)).toMatchObject({ ok: false, reason: "mirrored" });
  });

  it("refuses a stale base with the current version, a proposal that changes nothing, and the page's limit", async () => {
    const s = await setting();
    expect(await propose(s, s.agent, CHANGED, { baseVersion: 2 })).toMatchObject({ ok: false, reason: "stale-base", currentVersion: 1 });
    expect(await propose(s, s.agent, (await import("./test-fixtures")).BASE)).toMatchObject({ ok: false, reason: "no-change" });
    expect(await propose(s, s.agent, CHANGED)).toMatchObject({ ok: true });
    expect(await propose(s, s.cal, CHANGED.replace("12", "13"))).toMatchObject({ ok: true });
    // LIBRARY_OPEN_PROPOSALS_PER_PAGE is 2 here; a draft with nothing in it does not count.
    expect(await suggest(s, s.bea, CHANGED.replace("12", "14"))).toMatchObject({ ok: false, reason: "too-many" });
  });

  it("answers a retried proposal with the first, and refuses its key on another", async () => {
    const s = await setting();
    const key = randomId();
    const first = await propose(s, s.agent, CHANGED, { idempotencyKey: key });
    const again = await propose(s, s.agent, CHANGED, { idempotencyKey: key });
    expect(first).toMatchObject({ ok: true, replayed: false });
    expect(again).toMatchObject({ ok: true, replayed: true, proposalId: first.ok ? first.proposalId : "" });
    expect(await propose(s, s.agent, CHANGED.replace("12", "13"), { idempotencyKey: key })).toMatchObject({ ok: false, reason: "idempotency-key-reused" });
  });
});

describe("a person's draft", () => {
  it("is one per person per page, revised as they type, keeping a change's number while its hash holds", async () => {
    const s = await setting();
    const first = await suggest(s, s.bea, CHANGED);
    if (!first.ok || !first.proposalId) throw new Error("no draft");
    const before = await changeRows(first.proposalId);
    // Entering again opens the same draft, on its own base.
    const again = await startSuggesting({ actor: s.bea, organisationId: s.org.id, pageId: s.pageId });
    expect(again).toMatchObject({ ok: true, proposalId: first.proposalId, baseVersion: 1, markdown: CHANGED });
    const more = CHANGED.replace("Terms: net 30.", "Terms: net 45.");
    expect(await saveDraft({ actor: s.bea, organisationId: s.org.id, pageId: s.pageId, proposalId: first.proposalId, baseVersion: 1, markdown: more })).toMatchObject({ ok: true, proposalId: first.proposalId, changes: 2 });
    const after = await changeRows(first.proposalId);
    expect(after.map((c) => [c.number, c.hash === before[0]!.hash])).toEqual([
      [1, true],
      [2, false],
    ]);
    expect((await proposalRow(first.proposalId)).markdown).toBe(more);
  });

  it("makes nothing until it changes something, and is answered closed once it was reviewed", async () => {
    const s = await setting();
    const started = await startSuggesting({ actor: s.bea, organisationId: s.org.id, pageId: s.pageId });
    if (!started.ok) throw new Error(started.message);
    expect(await saveDraft({ actor: s.bea, organisationId: s.org.id, pageId: s.pageId, proposalId: null, baseVersion: started.baseVersion, markdown: started.markdown })).toEqual({ ok: true, proposalId: null, changes: 0 });
    const saved = await saveDraft({ actor: s.bea, organisationId: s.org.id, pageId: s.pageId, proposalId: null, baseVersion: started.baseVersion, markdown: CHANGED });
    if (!saved.ok || !saved.proposalId) throw new Error("no draft");
    const { decideChanges } = await import("./accept");
    expect(await decideChanges({ actor: s.cal, organisationId: s.org.id, proposalId: saved.proposalId, all: "reject" })).toMatchObject({ ok: true, status: "rejected" });
    expect(await saveDraft({ actor: s.bea, organisationId: s.org.id, pageId: s.pageId, proposalId: saved.proposalId, baseVersion: started.baseVersion, markdown: `${CHANGED}\nMore.\n` })).toMatchObject({ ok: false, reason: "closed" });
  });

  it("never writes the live doc or a version: entering cuts one only when the live session changed something", async () => {
    const s = await setting();
    await suggest(s, s.bea, CHANGED);
    expect(await latest(s.pageId)).toBe(1);
  });
});

describe("save_page where AI only proposes (question 3)", () => {
  it("files a person's Claude's write to an existing doc as a proposal, and a new page stays refused", async () => {
    const s = await setting();
    await aiSuggestsIn(s.org.id); // where AI only proposes: a type that says suggest (0049)
    const input = { actor: s.eve, organisationId: s.org.id, pageId: s.pageId, baseVersion: 1, markdown: CHANGED, channel: "mcp" as const, mcpSessionId: "mcs_eve", idempotencyKey: randomId() };
    const r = await writeOrPropose(input);
    expect(r).toMatchObject({ ok: true, outcome: "proposed", pageId: s.pageId, baseVersion: 1, changes: [{ number: 1 }], replayed: false, reviewPath: expect.stringMatching(/^\/p\/.+\/proposals\/prp_/) });
    expect(await writeOrPropose(input)).toMatchObject({ ok: true, outcome: "proposed", replayed: true });
    expect(await latest(s.pageId)).toBe(1);
    const proposalId = r.ok && r.outcome === "proposed" ? r.proposalId : "";
    expect(await proposalRow(proposalId)).toMatchObject({ source: "mcp", proposerId: s.eve.id, mcpSessionId: "mcs_eve" });
    // writePage keeps phase 2's answer for every other caller.
    expect(await writePage({ ...input, idempotencyKey: randomId() })).toMatchObject({ ok: false, reason: "proposals-only" });

    const fresh = newId("pge");
    await getDb().insert(pages).values({ id: fresh, organisationId: s.org.id, spaceId: s.spaceId, sortKey: "a2", kind: "doc", title: "Fresh" });
    expect(await writeOrPropose({ ...input, pageId: fresh, baseVersion: null, idempotencyKey: randomId() })).toMatchObject({ ok: false, reason: "proposals-only" });
  });

  it("writes directly where AI writes directly, and proposes for a reader the space lets suggest", async () => {
    const s = await setting();
    await getDb().update(spaces).set({ aiWritesDirectly: true }).where(eq(spaces.id, s.spaceId));
    const base = { organisationId: s.org.id, pageId: s.pageId, baseVersion: 1, markdown: CHANGED, channel: "mcp" as const, mcpSessionId: "mcs_x" };
    expect(await writeOrPropose({ ...base, actor: s.bea, idempotencyKey: randomId() })).toMatchObject({ ok: true, outcome: "proposed" });
    expect(await writeOrPropose({ ...base, actor: s.eve, idempotencyKey: randomId() })).toMatchObject({ ok: true, outcome: "version", version: 2 });
  });
});
