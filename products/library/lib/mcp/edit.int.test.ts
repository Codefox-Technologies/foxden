import { and, eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { settleNotices } from "@/lib/comments/test-jobs";
import { getDb } from "@/lib/db/client";
import { outlineOf } from "@/lib/doc/sections";
import { proposals, spaces, spaceTypes, versions } from "@/lib/db/schema";
import { seedOrg, seedPerson, seedSpace, type Org } from "@/lib/test/shell-factories";
import { createSessionHooks } from "@/lib/write/session";
import { addPage, liveText, says, type, write } from "@/lib/write/test-fixtures";
import { call, ctxOf, key } from "./test-calls";

/**
 * Release 3's `edit_page` (design §12; docs/mcp-server.md): small edits written through the write path, so they land,
 * merge into a live session or are proposed exactly where `save_page` would, with base version and idempotency key.
 */

const db = () => getDb();
const hooks = createSessionHooks();
const TOKEN = "ghp_Q7v2Kx9LmZ4pR8tY3wN6bJ1cH5dF0gSaEe2U"; // a GitHub token's shape, flagged by the shared scanner

let org: Org;
let cal: Awaited<ReturnType<typeof seedPerson>>;
let agent: Awaited<ReturnType<typeof seedPerson>> & { kind: "agent" };
let direct: { id: string };
let suggests: { id: string };

const textOf = async (pageId: string, number: number) =>
  (await db().select({ markdown: versions.markdown }).from(versions).where(and(eq(versions.pageId, pageId), eq(versions.number, number))))[0]?.markdown;
const numbers = async (pageId: string) => (await db().select({ n: versions.number }).from(versions).where(eq(versions.pageId, pageId))).map((r) => r.n).sort((a, b) => a - b);

/** A doc in `spaceId` with `markdown` as its first version, written by Cal. */
async function docWith(spaceId: string, markdown: string): Promise<string> {
  const pageId = await addPage(org.id, spaceId);
  const r = await write({ organisationId: org.id, pageId, userId: cal.id }, markdown, { baseVersion: null });
  expect(r.ok).toBe(true);
  return pageId;
}

/** About forty printed pages: forty sections of some 3,000 characters each. */
const LONG = Array.from({ length: 40 }, (_, i) => `## Part ${i + 1}\n\n${`Northwind's terms for part ${i + 1}, set out at length. `.repeat(55).trim()}\n`).join("\n");

const PLAN = ["# Plan", "", "Price: 10 per seat.", "", "## Risks", "", "- late supplier", "", "### Detail", "", "Notes.", "", "## Timeline", "", "Price: 10 per seat, held to March.", ""].join("\n");

beforeAll(async () => {
  org = await seedOrg();
  cal = await seedPerson(org, { name: "Cal Manager" });
  agent = { ...(await seedPerson(org, { kind: "agent", name: "Wiki agent" })), kind: "agent" };
  direct = await seedSpace(org, { members: [[cal.id, "manage"], [agent.id, "edit"]] });
  await db().update(spaces).set({ aiWritesDirectly: true }).where(eq(spaces.id, direct.id));
  suggests = await seedSpace(org, { kind: "client", members: [[cal.id, "manage"], [agent.id, "edit"]] });
  // Where AI only proposes (0049): a type that says suggest, with the space's own switch off.
  await db().update(spaceTypes).set({ agents: "suggest" }).where(and(eq(spaceTypes.organisationId, org.id), eq(spaceTypes.legacyKind, "client")));
});

afterAll(() => settleNotices([org.id]));

describe("edit_page", () => {
  it("appends a line to a forty-page doc without sending the doc, and without a base", async () => {
    expect(LONG.length).toBeGreaterThan(100_000);
    const page = await docWith(direct.id, LONG);
    const args = { page_id: page, edits: [{ op: "append", text: "- 6 Nov: renewed for a year." }], idempotency_key: key() };
    expect(JSON.stringify(args).length).toBeLessThan(200);
    const ctx = ctxOf(agent);
    const r = await call(ctx, "edit_page", args);
    expect(r.isError).toBeFalsy();
    expect(r.data).toMatchObject({ page_id: page, version: 2, outcome: "version", base_version: 1, replayed: false, session_id: ctx.sessionId, applied: [{ op: "append" }] });
    expect(await textOf(page, 2)).toBe(`${LONG}\n- 6 Nov: renewed for a year.\n`);
    const [v2] = await db().select({ channel: versions.channel, session: versions.mcpSessionId }).from(versions).where(and(eq(versions.pageId, page), eq(versions.number, 2)));
    expect(v2).toEqual({ channel: "mcp", session: ctx.sessionId });
  });

  it("refuses a replacement that matches twice with both lines and the current version, and saves nothing", async () => {
    const page = await docWith(direct.id, PLAN);
    const r = await call(ctxOf(agent), "edit_page", { page_id: page, base_version: 1, edits: [{ op: "replace", old: "10 per seat", new: "12 per seat" }], idempotency_key: key() });
    expect(r).toMatchObject({
      isError: true,
      data: { error: "several-matches", edit: 0, count: 2, current_version: 1, lines: [{ line: 3, text: "Price: 10 per seat." }, { line: 15, text: "Price: 10 per seat, held to March." }] },
    });
    expect(r.data.message).toMatch(/occurs 2 times.*replace_all.*Nothing was saved/);
    expect(await numbers(page)).toEqual([1]);

    // Words around it make it unique; replace_all takes every one.
    const once = await call(ctxOf(agent), "edit_page", { page_id: page, base_version: 1, edits: [{ old: "Price: 10 per seat.", new: "Price: 12 per seat." }], idempotency_key: key() });
    expect(once.data).toMatchObject({ version: 2, applied: [{ op: "replace", line: 3, count: 1 }] });
    const missing = await call(ctxOf(agent), "edit_page", { page_id: page, base_version: 2, edits: [{ op: "replace", old: "price: 12 PER seat", new: "x" }], idempotency_key: key() });
    expect(missing).toMatchObject({ isError: true, data: { error: "no-match", count: 0, current_version: 2, near: [{ line: 3 }] } });
  });

  it("changes only the section a heading path names", async () => {
    const page = await docWith(direct.id, PLAN);
    const r = await call(ctxOf(agent), "edit_page", { page_id: page, base_version: 1, edits: [{ op: "replace_section", section: "Plan > Risks", text: "- currency\n- late supplier" }], idempotency_key: key() });
    expect(r.data).toMatchObject({ version: 2, applied: [{ op: "replace_section", section: "risks" }] });
    const before = PLAN;
    const after = (await textOf(page, 2))!;
    const risks = outlineOf(before).sections.find((s) => s.id === "risks")!;
    const now = outlineOf(after).sections.find((s) => s.id === "risks")!;
    expect(after.slice(0, now.bodyOffset)).toBe(before.slice(0, risks.bodyOffset));
    expect(after.slice(now.end)).toBe(before.slice(risks.end));
    expect(after.slice(now.bodyOffset, now.end)).toBe("\n- currency\n- late supplier\n\n");

    // A section that is not there is answered with the outline, so the next call can name one.
    const miss = await call(ctxOf(agent), "edit_page", { page_id: page, base_version: 2, edits: [{ op: "append", section: "Budget", text: "Ten." }], idempotency_key: key() });
    expect(miss).toMatchObject({ isError: true, data: { error: "no-section", section: "Budget", current_version: 2 } });
    expect(miss.data.outline.map((s: { id: string }) => s.id)).toEqual(["plan", "risks", "timeline"]);
  });

  it("sets front matter properties and edits in order, all or none", async () => {
    const page = await docWith(direct.id, PLAN);
    const failed = await call(ctxOf(agent), "edit_page", {
      page_id: page,
      base_version: 1,
      edits: [{ op: "set_properties", properties: { status: "final" } }, { op: "replace", old: "not in the page", new: "x" }],
      idempotency_key: key(),
    });
    expect(failed).toMatchObject({ isError: true, data: { error: "no-match", edit: 1 } });
    expect(await numbers(page)).toEqual([1]);
    const r = await call(ctxOf(agent), "edit_page", {
      page_id: page,
      base_version: 1,
      edits: [{ op: "set_properties", properties: { status: "final", owner: "[[Head of sales]]" } }, { op: "prepend", section: "Timeline", text: "Agreed on 6 Nov." }],
      idempotency_key: key(),
    });
    expect(r.data).toMatchObject({ version: 2 });
    expect(await textOf(page, 2)).toBe(`---\nstatus: final\nowner: "[[Head of sales]]"\n---\n\n${PLAN.replace("## Timeline\n\n", "## Timeline\n\nAgreed on 6 Nov.\n\n")}`);
  });

  it("merges an append into the session of a person editing the page live, keeping what they typed", async () => {
    const page = await docWith(direct.id, PLAN);
    await hooks.open(page);
    // Cal is typing into the price, unsaved.
    await type({ organisationId: org.id, pageId: page }, PLAN.replace("Price: 10 per seat.", "Price: 11 per seat."), cal.id);
    const r = await call(ctxOf(agent), "edit_page", { page_id: page, edits: [{ op: "append", section: "Timeline", text: "Signed off on 6 Nov." }], idempotency_key: key() });
    expect(r.data).toMatchObject({ version: 2, outcome: "merged", base_version: 1 });
    expect(r.data.message).toMatch(/Merged into the session/);
    // The version is the append on what was saved; the live doc has both.
    expect(await textOf(page, 2)).toBe(`${PLAN}\nSigned off on 6 Nov.\n`);
    expect(says(await liveText(page))).toEqual(["Plan", "Price: 11 per seat.", "Risks", "late supplier", "Detail", "Notes.", "Timeline", "Price: 10 per seat, held to March.", "Signed off on 6 Nov."]);
    // A replacement against the version Cal's session started on is now stale.
    const stale = await call(ctxOf(agent), "edit_page", { page_id: page, base_version: 1, edits: [{ old: "Notes.", new: "More notes." }], idempotency_key: key() });
    expect(stale).toMatchObject({ isError: true, data: { error: "stale-base", current_version: 2 } });
  });

  it("answers a retry from its receipt even after the page moved on, and refuses the key for another request", async () => {
    const page = await docWith(direct.id, "# Log\n");
    const ctx = ctxOf(agent);
    const k = key();
    const args = { page_id: page, edits: [{ op: "append", text: "- one" }], idempotency_key: k };
    const first = await call(ctx, "edit_page", args);
    expect(first.data).toMatchObject({ version: 2, replayed: false });
    await write({ organisationId: org.id, pageId: page, userId: cal.id }, "# Log\n\n- one\n- two\n");
    const again = await call(ctx, "edit_page", args);
    expect(again.data).toMatchObject({ version: 2, replayed: true });
    expect(await numbers(page)).toEqual([1, 2, 3]);
    const other = await call(ctx, "edit_page", { ...args, edits: [{ op: "append", text: "- three" }] });
    expect(other).toMatchObject({ isError: true, data: { error: "idempotency-key-reused" } });
  });

  it("files a proposal where AI only proposes, as save_page does, an append on the version it finds", async () => {
    const page = await docWith(suggests.id, PLAN);
    const ctx = ctxOf(agent);
    const k = key();
    const r = await call(ctx, "edit_page", { page_id: page, base_version: 1, edits: [{ old: "Notes.", new: "Notes, checked." }], idempotency_key: k });
    expect(r.data).toMatchObject({ page_id: page, outcome: "proposed", base_version: 1, session_id: ctx.sessionId, applied: [{ op: "replace", line: 11 }] });
    expect(r.data.proposal_id).toMatch(/^prp_/);
    expect(await numbers(page)).toEqual([1]);
    const [row] = await db().select({ markdown: proposals.markdown }).from(proposals).where(eq(proposals.id, r.data.proposal_id));
    expect(row!.markdown).toBe(PLAN.replace("Notes.", "Notes, checked."));
    // The retry is the same proposal.
    const again = await call(ctx, "edit_page", { page_id: page, base_version: 1, edits: [{ old: "Notes.", new: "Notes, checked." }], idempotency_key: k });
    expect(again.data).toMatchObject({ outcome: "proposed", proposal_id: r.data.proposal_id, replayed: true });

    const appended = await call(ctx, "edit_page", { page_id: page, edits: [{ op: "append", text: "One more line." }], idempotency_key: key() });
    expect(appended.data).toMatchObject({ outcome: "proposed", base_version: 1 });
  });

  it("refuses what it cannot do, and says what would: no base for a replacement, a missing page, a file", async () => {
    const page = await docWith(direct.id, PLAN);
    const noBase = await call(ctxOf(agent), "edit_page", { page_id: page, edits: [{ old: "Notes.", new: "x" }], idempotency_key: key() });
    expect(noBase).toMatchObject({ isError: true, data: { error: "invalid-argument" } });
    expect(noBase.data.message).toMatch(/Send base_version/);
    const bad = await call(ctxOf(agent), "edit_page", { page_id: page, base_version: 1, edits: [{ op: "append", texts: "x" }], idempotency_key: key() });
    expect(bad).toMatchObject({ isError: true, data: { error: "invalid-argument", message: "edits[0]: append takes text, section, not texts." } });
    const hidden = await seedSpace(org, { members: [[cal.id, "manage"]] });
    const unseen = await docWith(hidden.id, PLAN);
    expect(await call(ctxOf(agent), "edit_page", { page_id: unseen, edits: [{ op: "append", text: "x" }], idempotency_key: key() })).toMatchObject({ isError: true, data: { error: "not-found" } });
    const file = await addPage(org.id, direct.id, "file");
    expect(await call(ctxOf(agent), "edit_page", { page_id: file, edits: [{ op: "append", text: "x" }], idempotency_key: key() })).toMatchObject({ isError: true, data: { error: "not-a-doc" } });
  });

  it("never lets an agent match against a version it may not read, and lets it add to one", async () => {
    const page = await docWith(direct.id, `# Access\n\nToken: ${TOKEN}\n`);
    const matched = await call(ctxOf(agent), "edit_page", { page_id: page, base_version: 1, edits: [{ old: "Token: ghp_", new: "x" }], idempotency_key: key() });
    expect(matched).toMatchObject({ isError: true, data: { error: "credential-flagged" } });
    expect(JSON.stringify(matched.data)).not.toContain("ghp_");
    const section = await call(ctxOf(agent), "edit_page", { page_id: page, edits: [{ op: "append", section: "Access", text: "x" }], idempotency_key: key() });
    expect(section).toMatchObject({ isError: true, data: { error: "credential-flagged" } });
    const added = await call(ctxOf(agent), "edit_page", { page_id: page, edits: [{ op: "append", text: "Rotate it." }], idempotency_key: key() });
    expect(added.data).toMatchObject({ version: 2, credential_flagged: true });
  });
});
