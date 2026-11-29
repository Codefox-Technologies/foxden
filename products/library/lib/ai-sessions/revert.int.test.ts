import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { asc, eq, sql } from "drizzle-orm";
import { afterAll, describe, expect, it } from "vitest";

/**
 * §18's "an AI session in a direct-write space is reverted in one action" (phase 3's question 6;
 * docs/ai-sessions.md), against a real database and a real file store. The session writes the way the
 * deck job does, through MCP's `save_page`: docs, a new doc, an open and locked pair of cuts (an artifact
 * and a PDF by upload link, each with its cut and source commit), and a page in the person's own space.
 * One action puts each back, sends the new doc to the trash, and leaves every page the session did not
 * touch, and every other person's edits, as they were; then the partial cases, one by one.
 */

const filesDir = mkdtempSync(path.join(os.tmpdir(), "library-revert-"));
process.env.LIBRARY_FILES_DIR = filesDir;
afterAll(() => rmSync(filesDir, { recursive: true, force: true }));

const transfer = await import("@/app/api/transfer/[token]/route");
const { ensurePersonalSpace } = await import("@/lib/auth/provision");
const { getDb } = await import("@/lib/db/client");
const { docState, pages, sessionReverts, spaces, versionCuts, versions } = await import("@/lib/db/schema");
const { newId } = await import("@/lib/ids");
const { handleMcpMessage } = await import("@/lib/mcp/server");
const { libraryToolset } = await import("@/lib/mcp/tools");
const { createPage } = await import("@/lib/pages/write");
const { seedOrg, seedPerson, seedSpace } = await import("@/lib/test/shell-factories");
const { createSessionHooks } = await import("@/lib/write/session");
const { liveText, says, type, write } = await import("@/lib/write/test-fixtures");
const { withPageLock } = await import("@/lib/doc/log");
const { insertVersion } = await import("@/lib/write/versions");
const { recordNamedSession } = await import("./register");
const { planRevert, revertSession } = await import("./revert");
type McpCtx = import("@/lib/mcp/auth").McpCtx;
type Person = Awaited<ReturnType<typeof seedPerson>>;

const db = () => getDb();
const C1 = "1111111111111111111111111111111111111111";
const C2 = "2222222222222222222222222222222222222222";
const doc = (...blocks: string[]) => blocks.join("\n\n") + "\n";
const person = (p: Person) => ({ ...p, kind: "person" as const });

async function call(ctx: McpCtx, name: string, args: Record<string, unknown>): Promise<Record<string, any>> {
  const res = await handleMcpMessage({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }, ctx, libraryToolset);
  const result = res!.result as { isError?: boolean; structuredContent?: Record<string, any> };
  if (result.isError) throw new Error(JSON.stringify(result.structuredContent));
  return result.structuredContent ?? {};
}
const put = (url: string, bytes: Buffer) => {
  const token = url.split("/api/transfer/")[1]!;
  return transfer.PUT(new Request(url, { method: "PUT", body: new Uint8Array(bytes) }), { params: Promise.resolve({ token }) });
};
const rows = (pageId: string) => db().select().from(versions).where(eq(versions.pageId, pageId)).orderBy(asc(versions.number));
const last = async (pageId: string) => (await rows(pageId)).at(-1)!;
const cutOf = async (versionId: string) => (await db().select().from(versionCuts).where(eq(versionCuts.versionId, versionId)))[0] ?? null;
const html = (title: string) => `<!doctype html><html><head><title>${title}</title></head><body><section data-section="a"><h1>${title}</h1></section></body></html>`;

/** A session's MCP context, recorded as `initialize` records one. */
async function sessionOf(p: Person, client = "Claude"): Promise<McpCtx> {
  const id = `mcs_${newId("usr").slice(4)}`;
  await recordNamedSession(db(), id, { organisationId: p.organisationId, userId: p.id, keyRef: "key_test", client });
  return { user: { id: p.id, organisationId: p.organisationId, role: p.role, kind: "person", name: p.name }, keyRef: "key_test", sessionId: id };
}

/** A team space where AI writes directly, its pages before the session, and the session itself. */
async function setting() {
  const org = await seedOrg();
  const ada = await seedPerson(org, { name: "Ada Lovelace" });
  const bea = await seedPerson(org, { name: "Bea Editor" });
  const cy = await seedPerson(org, { name: "Cy Reader" });
  const space = await seedSpace(org, { name: "Apex Rigging", visibility: "private", members: [[ada.id, "manage"], [bea.id, "edit"], [cy.id, "read"]] });
  await db().update(spaces).set({ aiWritesDirectly: true }).where(eq(spaces.id, space.id));
  const personal = await ensurePersonalSpace(db(), ada);

  // Before the session: two docs Bea wrote, and the deck's open and locked cuts from an earlier run.
  const docPage = async (title: string, text: string) => {
    const { id } = await createPage(db(), bea, { spaceId: space.id, title });
    const r = await write({ organisationId: org.id, pageId: id, userId: bea.id }, text);
    if (!r.ok) throw new Error(r.message);
    return id;
  };
  const plan = await docPage("Plan", doc("# Plan", "Intro.", "Middle.", "Closing."));
  const notes = await docPage("Notes", doc("# Notes", "One.", "Two."));
  const untouched = await docPage("Untouched", doc("# Untouched", "Leave me."));
  const earlier = await sessionOf(ada, "Deck job");
  const locked = await call(earlier, "save_page", { space: space.id, title: "Apex deck (PDF)", file_name: "apex.pdf", upload_size: 9, base_version: null, idempotency_key: newId("job"), source_commit: C1 });
  expect((await put(locked.upload.url, Buffer.from("pdf one!!"))).status).toBe(201);
  const open = await call(earlier, "save_page", { space: space.id, title: "Apex deck", html: html("Deck one"), base_version: null, idempotency_key: newId("job"), source_commit: C1, cut: "open", audience: "Apex", other_cut_page_id: locked.page_id });
  // The locked cut names its pair once both exist, as the deck job does.
  await db().insert(versionCuts).values({ organisationId: org.id, versionId: (await last(locked.page_id)).id, cut: "locked", audience: "Apex", otherCutPageId: open.page_id });

  // The session: both docs changed, a new doc, the pair's next cuts, and a page in Ada's own space.
  const ctx = await sessionOf(ada);
  await call(ctx, "save_page", { page_id: plan, markdown: doc("# Plan", "Intro, by Claude.", "Middle.", "Closing."), base_version: 2, idempotency_key: newId("job") });
  await call(ctx, "save_page", { page_id: notes, markdown: doc("# Notes", "One.", "Two.", "Three, by Claude."), base_version: 2, idempotency_key: newId("job") });
  const made = await call(ctx, "save_page", { space: space.id, title: "Claude's summary", markdown: doc("# Summary", "Made by Claude."), base_version: null, idempotency_key: newId("job") });
  const next = await call(ctx, "save_page", { page_id: locked.page_id, file_name: "apex.pdf", upload_size: 9, base_version: 1, idempotency_key: newId("job"), source_commit: C2, cut: "locked", audience: "Apex", other_cut_page_id: open.page_id });
  expect((await put(next.upload.url, Buffer.from("pdf two!!"))).status).toBe(201);
  await call(ctx, "save_page", { page_id: open.page_id, html: html("Deck two"), base_version: 1, idempotency_key: newId("job"), source_commit: C2, cut: "open", audience: "Apex", other_cut_page_id: locked.page_id });
  const own = await call(ctx, "save_page", { space: personal, title: "Ada's scratch", markdown: "# Scratch", base_version: null, idempotency_key: newId("job") });
  return { org, ada, bea, cy, space, personal, ctx, pages: { plan, notes, untouched, made: made.page_id as string, locked: locked.page_id as string, open: open.page_id as string, own: own.page_id as string } };
}

const outcomes = (answer: Awaited<ReturnType<typeof revertSession>>): Record<string, string> =>
  answer.ok ? Object.fromEntries(answer.pages.map((p) => [p.pageId, p.outcome])) : { refused: answer.reason };

describe("one action", () => {
  it("puts each page back, sends the new doc to the trash, and leaves the rest as it was", async () => {
    const s = await setting();
    const before = { untouched: await rows(s.pages.untouched), plan: (await rows(s.pages.plan)).slice(0, 2), notes: (await rows(s.pages.notes)).slice(0, 2) };

    const answer = await revertSession(person(s.ada), { sessionId: s.ctx.sessionId, idempotencyKey: newId("job") });
    expect(answer).toMatchObject({ ok: true, carryOn: false, dryRun: false });
    expect(outcomes(answer)).toEqual({
      [s.pages.plan]: "reverted",
      [s.pages.notes]: "reverted",
      [s.pages.made]: "trashed",
      [s.pages.locked]: "reverted",
      [s.pages.open]: "reverted",
      [s.pages.own]: "trashed",
    });

    const note = "Reverted the Claude session for Ada Lovelace";
    for (const [id, text] of [[s.pages.plan, doc("# Plan", "Intro.", "Middle.", "Closing.")], [s.pages.notes, doc("# Notes", "One.", "Two.")]] as const) {
      expect(await last(id)).toMatchObject({ number: 4, markdown: text, channel: "restore", note, authorIds: [s.ada.id], mcpSessionId: null });
    }
    // The earlier versions, everyone's, are as they were; so is the page the session never touched.
    expect((await rows(s.pages.plan)).slice(0, 2)).toEqual(before.plan);
    expect((await rows(s.pages.notes)).slice(0, 2)).toEqual(before.notes);
    expect(await rows(s.pages.untouched)).toEqual(before.untouched);

    // The pair: each back to its first cut's bytes, with that cut's pairing and source commit.
    const lockedRows = await rows(s.pages.locked);
    expect(lockedRows).toHaveLength(3);
    expect(lockedRows[2]).toMatchObject({ channel: "restore", note, blobHash: lockedRows[0]!.blobHash, fileName: "apex.pdf", sourceCommit: C1 });
    expect(await cutOf(lockedRows[2]!.id)).toMatchObject({ cut: "locked", audience: "Apex", otherCutPageId: s.pages.open });
    const openRows = await rows(s.pages.open);
    expect(openRows[2]).toMatchObject({ channel: "restore", note, blobHash: openRows[0]!.blobHash, sourceCommit: C1 });
    expect(await cutOf(openRows[2]!.id)).toMatchObject({ cut: "open", audience: "Apex", otherCutPageId: s.pages.locked });

    const trashed = await db().select({ id: pages.id, trashedAt: pages.trashedAt }).from(pages).where(eq(pages.spaceId, s.space.id));
    expect(trashed.filter((p) => p.trashedAt).map((p) => p.id)).toEqual([s.pages.made]);
  });

  it("applies nothing on a rerun, nor on a retry of the same call", async () => {
    const s = await setting();
    const key = newId("job");
    const first = await revertSession(person(s.ada), { sessionId: s.ctx.sessionId, idempotencyKey: key });
    const counts = async () => Promise.all(Object.values(s.pages).map(async (id) => (await rows(id)).length));
    const after = await counts();
    expect(await revertSession(person(s.ada), { sessionId: s.ctx.sessionId, idempotencyKey: key })).toEqual(first);
    const rerun = await revertSession(person(s.bea), { sessionId: s.ctx.sessionId, idempotencyKey: newId("job") });
    expect(Object.values(outcomes(rerun))).toEqual(expect.arrayContaining(["unchanged", "in-trash"]));
    expect(Object.values(outcomes(rerun)).every((o) => o === "unchanged" || o === "in-trash")).toBe(true);
    expect(await counts()).toEqual(after);
  });

  it("carries on past the pages one call works through, resuming where it stopped", async () => {
    const s = await setting();
    const key = newId("job");
    const first = await revertSession(person(s.ada), { sessionId: s.ctx.sessionId, idempotencyKey: key }, { pagesPerCall: 4 });
    expect(first).toMatchObject({ ok: true, carryOn: true });
    expect(first.ok && first.pages).toHaveLength(4);
    const second = await revertSession(person(s.ada), { sessionId: s.ctx.sessionId, idempotencyKey: key }, { pagesPerCall: 4 });
    expect(second).toMatchObject({ ok: true, carryOn: false });
    expect(second.ok && second.pages).toHaveLength(6);
    expect((await rows(s.pages.plan)).filter((v) => v.channel === "restore")).toHaveLength(1);
    // The same key for another session is refused.
    const other = await sessionOf(s.ada);
    await call(other, "save_page", { page_id: s.pages.untouched, markdown: doc("# Untouched", "Now touched."), base_version: 2, idempotency_key: newId("job") });
    expect(await revertSession(person(s.ada), { sessionId: other.sessionId, idempotencyKey: key })).toMatchObject({ ok: false, reason: "idempotency-key-reused" });
  });

  it("says first, in a dry run, what it would do to each page, and changes nothing", async () => {
    const s = await setting();
    const counts = async () => Promise.all(Object.values(s.pages).map(async (id) => (await rows(id)).length));
    const before = await counts();
    const dry = await revertSession(person(s.ada), { sessionId: s.ctx.sessionId, idempotencyKey: "", dryRun: true });
    expect(dry).toMatchObject({ ok: true, dryRun: true, revertId: null });
    expect(outcomes(dry)).toEqual({
      [s.pages.plan]: "reverted",
      [s.pages.notes]: "reverted",
      [s.pages.made]: "trashed",
      [s.pages.locked]: "reverted",
      [s.pages.open]: "reverted",
      [s.pages.own]: "trashed",
    });
    expect(dry.ok && dry.pages.find((p) => p.pageId === s.pages.plan)!.detail).toEqual({ before: 2 });
    expect(await counts()).toEqual(before);
    expect(await db().select().from(sessionReverts).where(eq(sessionReverts.sessionId, s.ctx.sessionId))).toEqual([]);
  });
});

describe("a page someone changed after the session", () => {
  it("merges a later edit elsewhere in the page: the session's change goes, theirs stays", async () => {
    const s = await setting();
    expect(await write({ organisationId: s.org.id, pageId: s.pages.plan, userId: s.bea.id }, doc("# Plan", "Intro, by Claude.", "Middle.", "Closing, by Bea."))).toMatchObject({ ok: true, version: 4 });
    const answer = await revertSession(person(s.ada), { sessionId: s.ctx.sessionId, idempotencyKey: newId("job") });
    expect(outcomes(answer)[s.pages.plan]).toBe("merged");
    expect(says((await last(s.pages.plan)).markdown!)).toEqual(["Plan", "Intro.", "Middle.", "Closing, by Bea."]);
  });

  it("leaves the page as it is when they changed the same passage, listed with its comparison", async () => {
    const s = await setting();
    await write({ organisationId: s.org.id, pageId: s.pages.plan, userId: s.bea.id }, doc("# Plan", "Intro, by Claude, then Bea.", "Middle.", "Closing."));
    const answer = await revertSession(person(s.ada), { sessionId: s.ctx.sessionId, idempotencyKey: newId("job") });
    expect(answer.ok && answer.pages.find((p) => p.pageId === s.pages.plan)).toMatchObject({ outcome: "conflict", version: null, detail: { compare: { from: 2, to: 4 } } });
    expect((await rows(s.pages.plan)).map((v) => v.number)).toEqual([1, 2, 3, 4]);
    // The other pages are reverted all the same.
    expect(outcomes(answer)[s.pages.notes]).toBe("reverted");
  });

  it("keeps a person's version between two of the session's", async () => {
    const s = await setting();
    await write({ organisationId: s.org.id, pageId: s.pages.notes, userId: s.bea.id }, doc("# Notes", "One, by Bea.", "Two.", "Three, by Claude."));
    await call(s.ctx, "save_page", { page_id: s.pages.notes, markdown: doc("# Notes", "One, by Bea.", "Two.", "Three, by Claude.", "Four, by Claude."), base_version: 4, idempotency_key: newId("job") });
    const answer = await revertSession(person(s.ada), { sessionId: s.ctx.sessionId, idempotencyKey: newId("job") });
    expect(outcomes(answer)[s.pages.notes]).toBe("merged");
    expect(says((await last(s.pages.notes)).markdown!)).toEqual(["Notes", "One, by Bea.", "Two."]);
  });

  it("cuts a live page's unsaved typing first, and keeps it", async () => {
    const s = await setting();
    const hooks = createSessionHooks();
    await hooks.open(s.pages.plan);
    expect(await type({ organisationId: s.org.id, pageId: s.pages.plan }, doc("# Plan", "Intro, by Claude.", "Middle.", "Closing, typed live."), s.bea.id)).toMatchObject({ ok: true });
    const dry = await revertSession(person(s.ada), { sessionId: s.ctx.sessionId, idempotencyKey: "", dryRun: true });
    expect(dry.ok && dry.pages.find((p) => p.pageId === s.pages.plan)!.outcome).toBe("merged");
    const answer = await revertSession(person(s.ada), { sessionId: s.ctx.sessionId, idempotencyKey: newId("job") });
    expect(outcomes(answer)[s.pages.plan]).toBe("merged");
    expect(says(await liveText(s.pages.plan))).toEqual(["Plan", "Intro.", "Middle.", "Closing, typed live."]);
    expect((await rows(s.pages.plan)).map((v) => v.channel)).toEqual(["editor", "import", "mcp", "editor", "restore"]);
  });

  it("lists a file someone uploaded since, and a page the session made that someone wrote in", async () => {
    const s = await setting();
    const theirs = await call(await sessionOf(s.bea, "Bea's Claude"), "save_page", { page_id: s.pages.locked, file_name: "apex.pdf", content_base64: Buffer.from("bea's pdf").toString("base64"), base_version: 2, idempotency_key: newId("job") });
    expect(theirs.version).toBe(3);
    await write({ organisationId: s.org.id, pageId: s.pages.made, userId: s.bea.id }, doc("# Summary", "Made by Claude.", "Bea adds."));
    const answer = await revertSession(person(s.ada), { sessionId: s.ctx.sessionId, idempotencyKey: newId("job") });
    expect(answer.ok && answer.pages.find((p) => p.pageId === s.pages.locked)).toMatchObject({ outcome: "conflict", detail: { compare: { from: 1, to: 3 } } });
    expect(outcomes(answer)[s.pages.made]).toBe("conflict");
    expect((await db().select({ t: pages.trashedAt }).from(pages).where(eq(pages.id, s.pages.made)))[0]!.t).toBeNull();
  });
});

describe("the rest", () => {
  it("lists a page the reverter can read but not edit, and never mentions one they cannot read", async () => {
    const s = await setting();
    const asCy = await revertSession(person(s.cy), { sessionId: s.ctx.sessionId, idempotencyKey: newId("job") });
    expect(new Set(Object.values(outcomes(asCy)))).toEqual(new Set(["read-only"]));
    expect(Object.keys(outcomes(asCy))).not.toContain(s.pages.own);
    const asBea = await revertSession(person(s.bea), { sessionId: s.ctx.sessionId, idempotencyKey: newId("job") });
    expect(Object.keys(outcomes(asBea))).not.toContain(s.pages.own);
    expect(outcomes(asBea)[s.pages.plan]).toBe("reverted");
    // Someone in another organisation, or who reads none of its pages, finds no such session.
    const stranger = await seedPerson(await seedOrg());
    expect(await revertSession(person(stranger), { sessionId: s.ctx.sessionId, idempotencyKey: newId("job") })).toMatchObject({ ok: false, reason: "not-found" });
  });

  it("withdraws the session's open proposals, on a page it wrote and one it only proposed to, and no one else's", async () => {
    const s = await setting();
    const { proposeEdit } = await import("@/lib/proposals/write");
    const { proposals } = await import("@/lib/db/schema");
    // A space where AI only proposes, and a page there the session never wrote.
    const team = await seedSpace(s.org, { name: "Pricing", visibility: "private", members: [[s.ada.id, "manage"], [s.bea.id, "edit"]] });
    const { id: pricing } = await createPage(db(), s.bea, { spaceId: team.id, title: "Pricing" });
    const priced = await write({ organisationId: s.org.id, pageId: pricing, userId: s.bea.id }, doc("# Pricing", "Ten a seat."));
    if (!priced.ok) throw new Error(priced.message);
    const propose = (pageId: string, base: number, markdown: string, sessionId: string) =>
      proposeEdit({ actor: person(s.ada), organisationId: s.org.id, pageId, baseVersion: base, markdown, idempotencyKey: newId("job"), mcpSessionId: sessionId });
    const onPlan = await propose(s.pages.plan, (await last(s.pages.plan)).number, doc("# Plan", "Intro, by Claude.", "Middle, proposed.", "Closing."), s.ctx.sessionId);
    const onPricing = await propose(pricing, priced.version, doc("# Pricing", "Twelve a seat."), s.ctx.sessionId);
    const another = await sessionOf(s.ada, "Another chat");
    const notOurs = await propose(pricing, priced.version, doc("# Pricing", "Eleven a seat."), another.sessionId);
    if (!onPlan.ok || !onPricing.ok || !notOurs.ok) throw new Error("a proposal was refused");

    const answer = await revertSession(person(s.bea), { sessionId: s.ctx.sessionId, idempotencyKey: newId("job") });
    expect(answer).toMatchObject({ ok: true, carryOn: false, proposalsWithdrawn: 2 });
    const status = async (id: string) => (await db().select({ status: proposals.status, by: proposals.decidedBy }).from(proposals).where(eq(proposals.id, id)))[0];
    expect(await status(onPlan.proposalId)).toEqual({ status: "withdrawn", by: s.bea.id });
    expect(await status(onPricing.proposalId)).toEqual({ status: "withdrawn", by: s.bea.id });
    expect(await status(notOurs.proposalId)).toEqual({ status: "open", by: null });
    // Cy only reads the pages: his revert withdraws nothing.
    const t = await setting();
    const theirs = await proposeEdit({ actor: person(t.ada), organisationId: t.org.id, pageId: t.pages.plan, baseVersion: (await last(t.pages.plan)).number, markdown: doc("# Plan", "Proposed."), idempotencyKey: newId("job"), mcpSessionId: t.ctx.sessionId });
    if (!theirs.ok) throw new Error(theirs.message);
    expect(await revertSession(person(t.cy), { sessionId: t.ctx.sessionId, idempotencyKey: newId("job") })).toMatchObject({ ok: true, proposalsWithdrawn: 0 });
    expect(await status(theirs.proposalId)).toEqual({ status: "open", by: null });
    // The proposals' notices were never the point here: settled, as comments' tests settle theirs.
    const { settleNotices } = await import("@/lib/comments/test-jobs");
    await settleNotices([s.org.id, t.org.id]);
  });

  it("lists a page in clash as retryable, and reverts it on a later run", async () => {
    const s = await setting();
    await db().update(docState).set({ state: "clash" }).where(eq(docState.pageId, s.pages.notes));
    const first = await revertSession(person(s.ada), { sessionId: s.ctx.sessionId, idempotencyKey: newId("job") });
    expect(outcomes(first)[s.pages.notes]).toBe("clash");
    expect((await last(s.pages.notes)).channel).toBe("mcp");
    await db().update(docState).set({ state: "idle" }).where(eq(docState.pageId, s.pages.notes));
    const second = await revertSession(person(s.ada), { sessionId: s.ctx.sessionId, idempotencyKey: newId("job") });
    expect(outcomes(second)[s.pages.notes]).toBe("reverted");
  });

  it("refuses a file whose earlier bytes were purged, and lists it", async () => {
    const s = await setting();
    const first = (await rows(s.pages.locked))[0]!;
    await db().transaction(async (tx) => {
      await tx.execute(sql`SET LOCAL library.purge = 'on'`);
      await tx.update(versions).set({ blobHash: null, fileName: null, purgedAt: new Date() }).where(eq(versions.id, first.id));
    });
    const answer = await revertSession(person(s.ada), { sessionId: s.ctx.sessionId, idempotencyKey: newId("job") });
    expect(answer.ok && answer.pages.find((p) => p.pageId === s.pages.locked)).toMatchObject({ outcome: "purged", detail: { before: 1 } });
    expect((await rows(s.pages.locked))).toHaveLength(2);
  });

  it("reverts a session from before 0034, grouped by the gap", async () => {
    const s = await setting();
    const ref = `codefox:${s.ada.id}`;
    const t = (await last(s.pages.untouched)).createdAt.getTime();
    const at = (minutes: number) => new Date(t + minutes * 60_000);
    await withPageLock(db(), s.pages.untouched, (tx) => insertVersion(tx, { organisationId: s.org.id, pageId: s.pages.untouched, markdown: doc("# Untouched", "Old run."), authorIds: [s.ada.id], channel: "mcp", mcpSessionId: ref, kept: { createdAt: at(1) } }));
    await withPageLock(db(), s.pages.untouched, (tx) => insertVersion(tx, { organisationId: s.org.id, pageId: s.pages.untouched, markdown: doc("# Untouched", "Next run."), authorIds: [s.ada.id], channel: "mcp", mcpSessionId: ref, kept: { createdAt: at(120) } }));
    const answer = await revertSession(person(s.ada), { sessionId: `${ref}@${at(120).getTime()}`, idempotencyKey: newId("job") });
    expect(outcomes(answer)).toEqual({ [s.pages.untouched]: "reverted" });
    expect(await last(s.pages.untouched)).toMatchObject({ markdown: doc("# Untouched", "Old run."), note: "Reverted the Foxden session for Ada Lovelace" });
  });
});

describe("the plan", () => {
  const v = (number: number, inSession: boolean, markdown: string) => ({ id: `v${number}`, number, inSession, markdown, content: null, blobHash: null, fileName: null, sourceCommit: null });
  it("goes back, merges, keeps, trashes and refuses as the ruling says", () => {
    expect(planRevert("doc", [v(1, false, "a\n"), v(2, true, "b\n")])).toMatchObject({ outcome: "reverted", to: { number: 1 } });
    expect(planRevert("doc", [v(1, true, "a\n")])).toEqual({ outcome: "trashed" });
    expect(planRevert("doc", [v(3, true, "a\n")])).toEqual({ outcome: "no-earlier" });
    expect(planRevert("doc", [v(1, false, "a\n\nx\n\ny\n"), v(2, true, "a\n\nb\n\nx\n\ny\n"), v(3, false, "a\n\nb\n\nx\n\ny\n\nc\n")])).toMatchObject({ outcome: "merged", markdown: "a\n\nx\n\ny\n\nc\n" });
    expect(planRevert("doc", [v(1, false, "a\n"), v(2, true, "b\n"), v(3, false, "c\n")])).toMatchObject({ outcome: "conflict", compare: { from: 1, to: 3 } });
    expect(planRevert("doc", [v(1, false, "a\n"), v(2, true, "b\n"), v(3, false, "a\n")])).toEqual({ outcome: "unchanged" });
    expect(planRevert("doc", [v(1, false, "a\n\nx\n\ny\n"), v(2, true, "b\n\nx\n\ny\n")], "b\n\nx\n\ny\n\nlive\n")).toMatchObject({ outcome: "merged", markdown: "a\n\nx\n\ny\n\nlive\n" });
  });
});

