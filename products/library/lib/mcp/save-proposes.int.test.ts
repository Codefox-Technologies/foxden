import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { and, eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { settleNotices } from "@/lib/comments/test-jobs";
import { getDb } from "@/lib/db/client";
import { pages, proposals, spaces, versionCuts, versions } from "@/lib/db/schema";
import { seedOrg, seedPerson, seedSpace, type Org } from "@/lib/test/shell-factories";
import { addPage, write } from "@/lib/write/test-fixtures";
import { call, ctxOf, key } from "./test-calls";
import { aiSuggestsIn } from "@/lib/test/space-types";

/**
 * Question 3 (the founder): `save_page` into a space where AI only proposes files a proposal for
 * an existing doc (`outcome: "proposed"`), and a new doc as a proposed page (release 3), while a file or an
 * artifact stays refused (`proposals-only`). Where AI writes directly, an agent's saves behave exactly as before, with
 * `session_id` the only thing added to their answers.
 */

const filesDir = mkdtempSync(path.join(os.tmpdir(), "library-mcp-proposes-"));
process.env.LIBRARY_FILES_DIR = filesDir;
afterAll(() => rmSync(filesDir, { recursive: true, force: true }));

const db = () => getDb();
const b64 = (s: string | Buffer) => Buffer.from(s).toString("base64");
const COMMIT = "0123456789abcdef0123456789abcdef01234567";
const HTML = '<!doctype html><html><body><section data-section="intro"><h1>Apex</h1><p>Hello <span data-reader-field="first_name">there</span>.</p></section></body></html>';

let org: Org;
let cal: Awaited<ReturnType<typeof seedPerson>>;
let bea: Awaited<ReturnType<typeof seedPerson>>;
let agent: Awaited<ReturnType<typeof seedPerson>> & { kind: "agent" };
let team: { id: string; slug: string };
let decks: { id: string; slug: string };
let doc: string;

beforeAll(async () => {
  org = await seedOrg();
  // Where AI only proposes: types that say suggest, as 0049 left every install already there.
  await aiSuggestsIn(org.id);
  cal = await seedPerson(org, { name: "Cal Manager" });
  bea = await seedPerson(org, { name: "Bea Reader" });
  agent = { ...(await seedPerson(org, { kind: "agent", name: "Deck agent" })), kind: "agent" };
  // A client space as Fennec makes them: the agent edits, and AI only proposes.
  team = await seedSpace(org, { kind: "client", members: [[cal.id, "manage"], [bea.id, "read"], [agent.id, "edit"]] });
  // A client space whose managers let AI save at once.
  decks = await seedSpace(org, { kind: "client", members: [[cal.id, "manage"], [agent.id, "edit"]] });
  await db().update(spaces).set({ aiWritesDirectly: true }).where(eq(spaces.id, decks.id));
  doc = await addPage(org.id, team.id);
  await write({ organisationId: org.id, pageId: doc, userId: cal.id }, "# Plan\n\nPrice: 10 per seat.\n\nScope: two sites.\n");
});

afterAll(() => settleNotices([org.id]));

describe("save_page where AI only proposes (question 3)", () => {
  it("files a proposal for an existing doc, on the version it read, and leaves the page as it was", async () => {
    const ctx = ctxOf(agent);
    const k = key();
    const r = await call(ctx, "save_page", { page_id: doc, base_version: 1, markdown: "# Plan\n\nPrice: 12 per seat.\n\nScope: two sites.\n", note: "New price", idempotency_key: k });
    expect(r.isError).toBeFalsy();
    expect(r.data).toMatchObject({ page_id: doc, outcome: "proposed", base_version: 1, replayed: false, credential_flagged: false, session_id: ctx.sessionId });
    expect(r.data.proposal_id).toMatch(/^prp_/);
    expect(r.data.changes).toHaveLength(1);
    expect(r.data.review_url).toMatch(new RegExp(`/p/${doc}/proposals/${r.data.proposal_id}$`));
    expect(r.data).not.toHaveProperty("version");
    expect((await db().select().from(versions).where(eq(versions.pageId, doc))).map((v) => v.number)).toEqual([1]);
    const [row] = await db().select().from(proposals).where(eq(proposals.id, r.data.proposal_id));
    expect(row).toMatchObject({ source: "mcp", mcpSessionId: ctx.sessionId, proposerId: agent.id, baseVersion: 1, note: "New price", status: "open" });

    // A retry answers the same proposal and files nothing twice.
    const again = await call(ctx, "save_page", { page_id: doc, base_version: 1, markdown: "# Plan\n\nPrice: 12 per seat.\n\nScope: two sites.\n", note: "New price", idempotency_key: k });
    expect(again.data).toMatchObject({ outcome: "proposed", proposal_id: r.data.proposal_id, replayed: true });
    expect(await db().select().from(proposals).where(and(eq(proposals.pageId, doc), eq(proposals.proposerId, agent.id)))).toHaveLength(1);
  });

  it("refuses a stale base with the current version, as every write is", async () => {
    const page = await addPage(org.id, team.id);
    await write({ organisationId: org.id, pageId: page, userId: cal.id }, "one\n");
    await write({ organisationId: org.id, pageId: page, userId: cal.id }, "two\n", { baseVersion: 1 });
    const r = await call(ctxOf(agent), "save_page", { page_id: page, base_version: 1, markdown: "three\n", idempotency_key: key() });
    expect(r).toMatchObject({ isError: true, data: { error: "stale-base", current_version: 2 } });
  });

  it("says a proposal keeps no source_commit, cut or name: they are a version's", async () => {
    const r = await call(ctxOf(agent), "save_page", { page_id: doc, base_version: 1, markdown: "# Plan\n\nPrice: 11 per seat.\n\nScope: two sites.\n", source_commit: COMMIT, version_name: "v2", idempotency_key: key() });
    expect(r.data.outcome).toBe("proposed");
    expect(r.data.message).toMatch(/source_commit, version_name name a version/);
  });

  it("files a new doc as a proposed page (release 3), and refuses a file and an artifact with proposals-only, leaving nothing behind", async () => {
    const ctx = ctxOf(agent);
    const newDoc = await call(ctx, "save_page", { space: team.slug, title: "Stray doc", markdown: "x", base_version: null, idempotency_key: key() });
    expect(newDoc.data).toMatchObject({ outcome: "proposed", page_id: null });
    const newFile = await call(ctx, "save_page", { space: team.slug, file_name: "stray.txt", content_base64: b64("x"), base_version: null, idempotency_key: key() });
    const newLink = await call(ctx, "save_page", { space: team.slug, file_name: "stray.pdf", upload_size: 20_000_000, base_version: null, idempotency_key: key() });
    const newArtifact = await call(ctx, "save_page", { space: team.slug, kind: "artifact", title: "Stray deck", html: HTML, base_version: null, idempotency_key: key() });
    for (const r of [newFile, newLink, newArtifact]) {
      expect(r.data.error).toBe("proposals-only");
      expect(r.data.message).toMatch(/a file, an artifact or a template's copy cannot be proposed/);
      expect(r.data.message).not.toMatch(/later phase/);
    }
    const titles = (await db().select({ title: pages.title }).from(pages).where(eq(pages.spaceId, team.id))).map((p) => p.title);
    for (const stray of ["Stray doc", "Stray deck", "stray.txt", "stray.pdf"]) expect(titles).not.toContain(stray);
  });

  it("refuses the next version of an existing file or artifact with proposals-only", async () => {
    // Made where a person writes, then the space is one where AI only proposes.
    const made = await call(ctxOf(cal), "save_page", { space: decks.slug, file_name: "terms.txt", content_base64: b64("terms"), base_version: null, idempotency_key: key() });
    const art = await call(ctxOf(cal), "save_page", { space: decks.slug, kind: "artifact", title: "Deck", html: HTML, base_version: null, idempotency_key: key() });
    await db().update(spaces).set({ aiWritesDirectly: false }).where(eq(spaces.id, decks.id));
    try {
      const file = await call(ctxOf(agent), "save_page", { page_id: made.data.page_id, file_name: "terms.txt", content_base64: b64("new terms"), base_version: 1, idempotency_key: key() });
      const artifact = await call(ctxOf(agent), "save_page", { page_id: art.data.page_id, html: HTML.replace("Apex", "Apex 2"), base_version: 1, idempotency_key: key() });
      expect(file.data.error).toBe("proposals-only");
      expect(artifact.data.error).toBe("proposals-only");
    } finally {
      await db().update(spaces).set({ aiWritesDirectly: true }).where(eq(spaces.id, decks.id));
    }
  });

  it("files a reader's save as a proposal where the space lets readers suggest, and refuses it where only editors may", async () => {
    const asked = { page_id: doc, base_version: 1, markdown: "# Plan\n\nPrice: 10 per seat.\n\nScope: three sites.\n" };
    const r = await call(ctxOf(bea), "save_page", { ...asked, idempotency_key: key() });
    expect(r.data).toMatchObject({ outcome: "proposed" });
    await db().update(spaces).set({ suggestionsFrom: "editors" }).where(eq(spaces.id, team.id));
    try {
      const no = await call(ctxOf(bea), "save_page", { ...asked, markdown: "# Plan\n\nPrice: 9 per seat.\n\nScope: two sites.\n", idempotency_key: key() });
      expect(no).toMatchObject({ isError: true, data: { error: "forbidden" } });
    } finally {
      await db().update(spaces).set({ suggestionsFrom: "readers" }).where(eq(spaces.id, team.id));
    }
  });
});

describe("save_page where AI writes directly, unchanged", () => {
  it("lands a doc, a file with its provenance and cut, an upload link and an artifact as before, adding only session_id", async () => {
    const ctx = ctxOf(agent);
    const proposedBefore = (await db().select().from(proposals).where(eq(proposals.proposerId, agent.id))).length;
    const other = await call(ctx, "save_page", { space: decks.slug, title: "Apex deck (locked)", markdown: "# Locked", base_version: null, idempotency_key: key() });
    const created = await call(ctx, "save_page", { space: decks.slug, title: "Apex notes", markdown: "# Apex", base_version: null, source_commit: COMMIT, idempotency_key: key() });
    // H18 adds links, what the doc links and what it names without a link.
    expect(Object.keys(created.data).sort()).toEqual(["credential_flagged", "links", "outcome", "page_id", "replayed", "session_id", "url", "version"]);
    expect(created.data).toMatchObject({ version: 1, outcome: "version", session_id: ctx.sessionId });
    const updated = await call(ctx, "save_page", { page_id: created.data.page_id, markdown: "# Apex\n\nMore.", base_version: 1, idempotency_key: key() });
    expect(updated.data).toMatchObject({ version: 2, outcome: "version" });

    const file = await call(ctx, "save_page", {
      space: decks.slug,
      file_name: "apex.txt",
      content_base64: b64("open cut"),
      base_version: null,
      source_commit: COMMIT,
      cut: "open",
      audience: "Apex",
      other_cut_page_id: other.data.page_id,
      idempotency_key: key(),
    });
    // Release 2 adds `scan` (a file not yet scanned is said to be that), an additive field.
    expect(Object.keys(file.data).sort()).toEqual(["credential_flagged", "file", "message", "outcome", "page_id", "replayed", "scan", "session_id", "url", "version"]);
    const [said] = await db().select({ commit: versions.sourceCommit, cut: versionCuts.cut, audience: versionCuts.audience, other: versionCuts.otherCutPageId }).from(versions).innerJoin(versionCuts, eq(versionCuts.versionId, versions.id)).where(eq(versions.pageId, file.data.page_id));
    expect(said).toEqual({ commit: COMMIT, cut: "open", audience: "Apex", other: other.data.page_id });

    const link = await call(ctx, "save_page", { space: decks.slug, file_name: "big.pdf", upload_size: 20_000_000, base_version: null, idempotency_key: key() });
    expect(Object.keys(link.data).sort()).toEqual(["message", "page_id", "replayed", "session_id", "upload", "url"]);

    const artifact = await call(ctx, "save_page", { space: decks.slug, kind: "artifact", title: "Apex one-pager", html: HTML, base_version: null, source_commit: COMMIT, cut: "locked", idempotency_key: key() });
    expect(artifact.data).toMatchObject({ version: 1, outcome: "version", kind: "artifact", sections: [{ id: "intro" }], reader_fields: ["first_name"], session_id: ctx.sessionId });
    // The folder adds `kept`, `unnamed` and `by_path` (what the version holds, what of it nothing names, and which
    // pictures and films answer at their paths though the page names them nowhere) and `frame` (a sheet, or an app's
    // window), additive fields.
    expect(Object.keys(artifact.data).sort()).toEqual(["by_path", "credential_flagged", "dropped_when_shown", "frame", "kept", "kind", "not_kept", "outcome", "page_id", "reader_fields", "replayed", "sections", "session_id", "unnamed", "url", "version"]);
    // Nothing the agent saved here became a proposal.
    expect(await db().select().from(proposals).where(eq(proposals.proposerId, agent.id))).toHaveLength(proposedBefore);
  });
});
