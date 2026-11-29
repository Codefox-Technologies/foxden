import { and, eq, inArray, sql } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { getDb } from "@/lib/db/client";
import { audit, clashes, docState, docUpdates, links, pages, pageSearch, versions } from "@/lib/db/schema";
import { createPage, trashPage } from "@/lib/pages/write";
import type { Viewer } from "@/lib/spaces/access";
import { rewriteLinksToMoved } from "@/lib/links/rename";
import { seedOrg, seedPerson, seedSpace } from "@/lib/test/shell-factories";
import { liveText, type, versionRows, write } from "./test-fixtures";
import { moveToSpace, planMove } from "./move";
import { endSession, openSession } from "./session";

/** Moving a page to another space (§8.1): who may, what goes, what stays behind, and what refuses. */

const db = () => getDb();
const as = (v: Viewer) => ({ ...v, kind: "person" as const });
const DRAFT = "Acquisition draft terms";
const TYPED = "typed in a session";

async function setting() {
  const org = await seedOrg();
  const mover = await seedPerson(org);
  const reader = await seedPerson(org);
  const source = await seedSpace(org, { name: "Deals", members: [[mover.id, "manage"], [reader.id, "read"]] });
  const destination = await seedSpace(org, { name: "Handbook", members: [[mover.id, "edit"], [reader.id, "read"]] });
  const save = async (pageId: string, markdown: string) => {
    const r = await write({ organisationId: org.id, pageId, userId: mover.id }, markdown);
    if (!r.ok) throw new Error(r.message);
  };
  const page = async (spaceId: string, title: string, markdown?: string, parentId?: string) => {
    const { id } = await createPage(db(), mover, { spaceId, title, parentId });
    if (markdown !== undefined) await save(id, markdown);
    return id;
  };
  return { org, mover, reader, source, destination, save, page };
}

/** Every row about these pages that could hold text, as one string. */
async function everythingAbout(pageIds: string[]): Promise<string> {
  const rows = await Promise.all([
    db().select().from(versions).where(inArray(versions.pageId, pageIds)),
    db().select().from(clashes).where(inArray(clashes.pageId, pageIds)),
    db().select().from(links).where(inArray(links.fromPageId, pageIds)),
    db().select().from(pageSearch).where(inArray(pageSearch.pageId, pageIds)),
  ]);
  const log = await db().select({ bytes: docUpdates.bytes }).from(docUpdates).where(inArray(docUpdates.pageId, pageIds));
  const snapshots = await db().select({ bytes: docState.snapshot }).from(docState).where(inArray(docState.pageId, pageIds));
  return JSON.stringify(rows) + [...log, ...snapshots].map((r) => (r.bytes ? Buffer.from(r.bytes).toString("latin1") : "")).join("");
}

describe("moving a page to another space", () => {
  it("takes the page and the live pages under it, and by default nothing of their history", async () => {
    const s = await setting();
    const plan = await s.page(s.source.id, "Plan", `# Plan\n\n${DRAFT}.\n`);
    const child = await s.page(s.source.id, "Plan detail", `${DRAFT}, in detail.\n`, plan);
    const gone = await s.page(s.source.id, "Old notes", "Old.\n", plan);
    await trashPage(db(), s.mover, gone);
    // A session that typed text and ended: the log still holds what it typed.
    await openSession(db(), plan);
    await type({ organisationId: s.org.id, pageId: plan }, `# Plan\n\n${DRAFT}, ${TYPED}.\n`, s.mover.id);
    await endSession(db(), plan, { authorIds: [s.mover.id] });
    await s.save(plan, "# Plan\n\nThe agreed plan.\n");
    await s.save(child, "The agreed detail.\n");
    const [before] = await db().select({ epoch: docState.epoch }).from(docState).where(eq(docState.pageId, plan));

    expect(await planMove(as(s.mover), plan)).toMatchObject({ pages: [{ id: plan }, { id: child }], earlierVersions: 5, shares: [], refusal: null, open: null });
    const moved = await moveToSpace({ person: as(s.mover), pageId: plan, spaceId: s.destination.id, withHistory: false });
    expect(moved).toEqual({ ok: true, pages: [plan, child], versionsDropped: 5 });

    const rows = await db().select().from(pages).where(inArray(pages.id, [plan, child, gone]));
    const of = (id: string) => rows.find((r) => r.id === id)!;
    expect(of(plan)).toMatchObject({ spaceId: s.destination.id, parentId: null });
    expect(of(child)).toMatchObject({ spaceId: s.destination.id, parentId: plan });
    // The trashed page stays in the old space's trash, at its top level.
    expect(of(gone)).toMatchObject({ spaceId: s.source.id, parentId: null });
    expect(of(gone).trashedAt).not.toBeNull();

    expect((await versionRows(plan)).map((v) => [v.number, v.markdown])).toEqual([[4, "# Plan\n\nThe agreed plan.\n"]]);
    expect((await versionRows(child)).map((v) => v.number)).toEqual([3]);
    const text = await everythingAbout([plan, child]);
    expect(text).not.toContain(DRAFT);
    expect(text).not.toContain(TYPED);
    // The live doc is the latest version now, on a new epoch, so a browser's cached copy is discarded.
    expect(await liveText(plan)).toBe("# Plan\n\nThe agreed plan.\n");
    const [after] = await db().select({ epoch: docState.epoch, base: docState.baseVersion }).from(docState).where(eq(docState.pageId, plan));
    expect(after!.epoch).toBe(before!.epoch + 1);
    expect(after!.base).toBe(4);

    const [record] = await db().select().from(audit).where(and(eq(audit.subjectId, plan), eq(audit.action, "page.moved")));
    expect(record).toMatchObject({ actorId: s.mover.id, detail: { from: s.source.id, to: s.destination.id, pages: [plan, child], withHistory: false, versionsDropped: 5 } });
  });

  it("brings the history when the mover asks", async () => {
    const s = await setting();
    const plan = await s.page(s.source.id, "Plan", "One.\n");
    await s.save(plan, "Two.\n");
    expect(await moveToSpace({ person: as(s.mover), pageId: plan, spaceId: s.destination.id, withHistory: true })).toEqual({ ok: true, pages: [plan], versionsDropped: 0 });
    expect((await versionRows(plan)).map((v) => v.markdown)).toEqual(["", "One.\n", "Two.\n"]);
  });

  it("keeps the index right: its search row follows it, its own links resolve in its new space, and links by title it left resolve without it", async () => {
    const s = await setting();
    const oldGlossary = await s.page(s.source.id, "Glossary");
    const newGlossary = await s.page(s.destination.id, "Glossary");
    const plan = await s.page(s.source.id, "Plan", "See [[Glossary]].\n");
    const index = await s.page(s.source.id, "Index", "Start at [[Plan]].\n");
    const waiting = await s.page(s.destination.id, "Waiting", "Read [[Plan]] once it is here.\n");
    const target = async (from: string) => (await db().select({ to: links.toPageId }).from(links).where(eq(links.fromPageId, from)))[0]!.to;
    expect([await target(plan), await target(index), await target(waiting)]).toEqual([oldGlossary, plan, null]);

    expect(await moveToSpace({ person: as(s.mover), pageId: plan, spaceId: s.destination.id, withHistory: false })).toMatchObject({ ok: true });
    expect([await target(plan), await target(index), await target(waiting)]).toEqual([newGlossary, null, plan]);
    const [row] = await db().select({ spaceId: pageSearch.spaceId, authors: pageSearch.authorIds }).from(pageSearch).where(eq(pageSearch.pageId, plan));
    expect(row).toEqual({ spaceId: s.destination.id, authors: [s.mover.id] });
  });

  it("answers the links it left naming nothing, which are rewritten to name the page in its new space where every reader can open it", async () => {
    const s = await setting();
    const open = await seedSpace(s.org, { name: "Open", visibility: "org", members: [[s.mover.id, "edit"]] });
    const plan = await s.page(s.source.id, "Plan", "Text.\n");
    const index = await s.page(s.source.id, "Index", "Start at [[Plan#Steps|the steps]].\n");
    const moved = await moveToSpace({ person: as(s.mover), pageId: plan, spaceId: open.id, withHistory: false });
    if (!moved.ok) throw new Error(moved.message);
    expect(moved.linksLeft).toEqual([{ fromPageId: index, ordinal: 0 }]);
    expect(await rewriteLinksToMoved(db(), s.mover, { spaceId: open.id, links: moved.linksLeft! })).toEqual({ rewritten: 1, narrowed: 0 });
    expect((await versionRows(index)).at(-1)).toMatchObject({ channel: "rename", markdown: `Start at [[${open.slug}:Plan#Steps|the steps]].\n` });
    expect((await db().select({ to: links.toPageId }).from(links).where(eq(links.fromPageId, index)))[0]!.to).toBe(plan);

    // Into a private space, a link from a space whose readers cannot all open it is left naming nothing.
    const secret = await s.page(s.source.id, "Secret plan", "Text.\n");
    const notes = await s.page(s.source.id, "Notes", "See [[Secret plan]].\n");
    // A page linking to it that the mover cannot read is left too, and not counted: the number says nothing they cannot see.
    const readers = await seedSpace(s.org, { name: "Reader's own", members: [[s.reader.id, "manage"]] });
    const { id: theirs } = await createPage(db(), s.reader, { spaceId: readers.id, title: "Their notes" });
    const saved = await write({ organisationId: s.org.id, pageId: theirs, userId: s.reader.id }, `See [[${s.source.slug}:Secret plan]].\n`);
    if (!saved.ok) throw new Error(saved.message);
    const hidden = await moveToSpace({ person: as(s.mover), pageId: secret, spaceId: s.destination.id, withHistory: false });
    if (!hidden.ok) throw new Error(hidden.message);
    expect(await rewriteLinksToMoved(db(), s.mover, { spaceId: s.destination.id, links: hidden.linksLeft ?? [] })).toEqual({ rewritten: 0, narrowed: 1 });
    expect((await versionRows(notes)).at(-1)!.markdown).toBe("See [[Secret plan]].\n");
    expect(hidden.linksLeft?.map((l) => l.fromPageId).sort()).toEqual([notes, theirs].sort());
  });

  it("is refused like a missing page by someone without edit in either space, and nothing moves", async () => {
    const s = await setting();
    const plan = await s.page(s.source.id, "Plan", "Text.\n");
    const readOnly = await seedSpace(s.org, { members: [[s.mover.id, "read"]] });
    const own = await seedSpace(s.org, { members: [[s.reader.id, "manage"]] });
    const foreign = await seedPerson(await seedOrg(), { role: "admin" });
    const attempts = [
      { who: s.reader, to: own.id }, // reads the page's space, edits the destination
      { who: s.mover, to: readOnly.id }, // edits the page's space, only reads the destination
      { who: s.mover, to: (await seedSpace(s.org)).id }, // a private space they cannot read at all
      { who: foreign, to: s.destination.id },
    ];
    for (const { who, to } of attempts) {
      const result = await moveToSpace({ person: as(who), pageId: plan, spaceId: to, withHistory: false });
      expect(result).toMatchObject({ ok: false, reason: "not-found", message: expect.stringMatching(/does not exist, or you cannot/) });
      expect(JSON.stringify(result)).not.toContain("Plan");
    }
    expect(await planMove(as(s.reader), plan)).toBeNull();
    expect((await db().select({ spaceId: pages.spaceId }).from(pages).where(eq(pages.id, plan)))[0]!.spaceId).toBe(s.source.id);
    expect(await versionRows(plan)).toHaveLength(2);
  });

  it("refuses a page someone has open, or one under it, and says which", async () => {
    const s = await setting();
    const plan = await s.page(s.source.id, "Plan", "Text.\n");
    const child = await s.page(s.source.id, "Open child", "Text.\n", plan);
    await openSession(db(), child);
    expect(await planMove(as(s.mover), plan)).toMatchObject({ open: "Open child", refusal: null });
    const refused = await moveToSpace({ person: as(s.mover), pageId: plan, spaceId: s.destination.id, withHistory: false, waitMs: 0 });
    expect(refused).toMatchObject({ ok: false, reason: "open", message: expect.stringContaining('"Open child" is open in the editor') });
    expect(await versionRows(plan)).toHaveLength(2);

    // A session that ends while the move waits (the mover's own tab, just left) lets it through.
    setTimeout(() => void endSession(db(), child, { authorIds: [s.mover.id] }), 300);
    expect(await moveToSpace({ person: as(s.mover), pageId: plan, spaceId: s.destination.id, withHistory: false, waitMs: 5_000 })).toMatchObject({ ok: true });
    expect(await moveToSpace({ person: as(s.mover), pageId: plan, spaceId: s.destination.id, withHistory: false })).toMatchObject({ ok: false, reason: "same-space" });
  });

  it("refuses a page with a clash to resolve, which no wait ends", async () => {
    const s = await setting();
    const page = await s.page(s.source.id, "Clashing", "The original line.\n");
    await openSession(db(), page);
    await type({ organisationId: s.org.id, pageId: page }, "The line as typed live.\n", s.mover.id);
    await s.save(page, "The line as written from outside.\n");
    expect((await db().select({ state: docState.state }).from(docState).where(eq(docState.pageId, page)))[0]!.state).toBe("clash");
    expect(await planMove(as(s.mover), page)).toMatchObject({ refusal: expect.stringContaining('"Clashing" has a clash'), open: null });
    expect(await moveToSpace({ person: as(s.mover), pageId: page, spaceId: s.destination.id, withHistory: false, waitMs: 0 })).toMatchObject({
      ok: false,
      reason: "open",
      message: expect.stringContaining("has a clash"),
    });
  });

  it("takes the page locks in ascending order with the space locks after, so two crossing moves both finish", async () => {
    const s = await setting();
    const there = await s.page(s.source.id, "There", "A.\n");
    const back = await s.page(s.destination.id, "Back", "B.\n");
    const results = await Promise.all([
      moveToSpace({ person: as(s.mover), pageId: there, spaceId: s.destination.id, withHistory: false }),
      moveToSpace({ person: as(s.mover), pageId: back, spaceId: s.source.id, withHistory: false }),
    ]);
    expect(results).toMatchObject([{ ok: true }, { ok: true }]);
    const [x] = await db().execute(sql`SELECT (SELECT space_id FROM pages WHERE id = ${there}) AS there, (SELECT space_id FROM pages WHERE id = ${back}) AS back`) as unknown as Array<{ there: string; back: string }>;
    expect(x).toEqual({ there: s.destination.id, back: s.source.id });
  });
});
