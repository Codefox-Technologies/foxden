import { randomBytes } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { eq } from "drizzle-orm";
import { randomId } from "@codefox/shared/ids/index.ts";
import { describe, expect, it } from "vitest";
import { getDb } from "@/lib/db/client";
import { withPageLock } from "@/lib/doc/log";
import { spaces, versions } from "@/lib/db/schema";
import { uploadFilePage, uploadFileVersion } from "@/lib/files/upload";
import { volumeStore } from "@/lib/files/store";
import { newId } from "@/lib/ids";
import { MAX_DIFF_BYTES } from "@/lib/mcp/diff";
import { recordVisit } from "@/lib/pages/personal";
import { createPage } from "@/lib/pages/write";
import type { Viewer } from "@/lib/spaces/access";
import { chunks } from "@/lib/test/pdf";
import { seedOrg, seedPerson, seedSpace } from "@/lib/test/shell-factories";
import { versionRows, write } from "@/lib/write/test-fixtures";
import { insertVersion } from "@/lib/write/versions";
import { writePage } from "@/lib/write/write";
import { compareVersions, versionMarkdown } from "./compare";
import { changedSince, isAiWrite, name, restore, versionHistory } from "./history";

/** History, compare, restore, named versions and "what changed since I last looked" (§6.4, §15.4). */

const db = () => getDb();
const as = (v: Viewer) => ({ ...v, kind: "person" as const });
const TOKEN = "ghp_Q7v2Kx9LmZ4pR8tY3wN6bJ1cH5dF0gSaEe2U"; // a GitHub token's shape, flagged by the shared scanner
const MISSING = /does not exist, or you cannot open it/;

async function setting() {
  const org = await seedOrg();
  const editor = await seedPerson(org, { name: "Ada Editor" });
  const other = await seedPerson(org, { name: "Bea Other" });
  const reader = await seedPerson(org, { name: "Cy Reader" });
  const space = await seedSpace(org, { visibility: "org", members: [[editor.id, "manage"], [other.id, "edit"], [reader.id, "read"]] });
  const { id } = await createPage(db(), editor, { spaceId: space.id, title: "Roadmap" });
  const save = async (who: Viewer, markdown: string) => {
    const r = await write({ organisationId: org.id, pageId: id, userId: who.id }, markdown);
    if (!r.ok) throw new Error(r.message);
    return r.version;
  };
  return { org, editor, other, reader, space, id, save };
}

describe("restore", () => {
  it("makes a new version with the old text and leaves every version before it as it was", async () => {
    const s = await setting();
    await s.save(s.editor, "First draft.\n");
    await s.save(s.other, "Second draft.\n");
    const before = await versionRows(s.id);
    const key = randomId();

    expect(await restore(db(), as(s.editor), { pageId: s.id, version: 2, baseVersion: 3, idempotencyKey: key })).toBe(4);
    const after = await versionRows(s.id);
    expect(after.slice(0, 3)).toEqual(before);
    expect(after[3]).toMatchObject({ number: 4, markdown: "First draft.\n", channel: "restore", note: "Restored version 2", authorIds: [s.editor.id] });

    // A retry of the same click is the same restore; a page that moved on since is refused, not overwritten.
    expect(await restore(db(), as(s.editor), { pageId: s.id, version: 2, baseVersion: 3, idempotencyKey: key })).toBe(4);
    await expect(restore(db(), as(s.editor), { pageId: s.id, version: 1, baseVersion: 3, idempotencyKey: randomId() })).rejects.toThrow(/moved on to version 4/);
    expect(await versionRows(s.id)).toHaveLength(4);
  });

  it("is refused like a missing page without the edit right, and for a file version", async () => {
    const s = await setting();
    await s.save(s.editor, "Text.\n");
    for (const who of [s.reader, await seedPerson(await seedOrg(), { role: "admin" })]) {
      await expect(restore(db(), as(who), { pageId: s.id, version: 1, baseVersion: 2, idempotencyKey: randomId() })).rejects.toThrow(MISSING);
      await expect(name(db(), as(who), { pageId: s.id, version: 1, name: "Mine" })).rejects.toThrow(MISSING);
    }
    await expect(restore(db(), as(s.editor), { pageId: s.id, version: 99, baseVersion: 2, idempotencyKey: randomId() })).rejects.toThrow(MISSING);
    expect(await versionRows(s.id)).toHaveLength(2);
    expect((await versionRows(s.id)).map((v) => v.name)).toEqual([null, null]);
  });
});

describe("named versions", () => {
  it("names a version and clears it, the one thing about a version that changes", async () => {
    const s = await setting();
    await s.save(s.editor, "Sent.\n");
    await name(db(), as(s.other), { pageId: s.id, version: 2, name: "  Sent to   Apex, v2 " });
    expect((await versionHistory(db(), s.reader, s.id))!.versions[0]).toMatchObject({ number: 2, name: "Sent to Apex, v2" });
    await name(db(), as(s.other), { pageId: s.id, version: 2, name: "" });
    expect((await versionRows(s.id))[1]!.name).toBeNull();
    await expect(name(db(), as(s.other), { pageId: s.id, version: 2, name: "x".repeat(121) })).rejects.toThrow(/at most 120/);
  });
});

describe("the history list", () => {
  it("pages by 100, newest first, by version number", async () => {
    const s = await setting();
    await db().insert(versions).values(
      Array.from({ length: 204 }, (_, i) => ({ id: newId("ver"), organisationId: s.org.id, pageId: s.id, number: i + 2, markdown: `v${i + 2}\n`, authorIds: [s.editor.id], channel: "import" as const })),
    );
    const first = (await versionHistory(db(), s.reader, s.id))!;
    expect(first.latest).toBe(205);
    expect(first.versions.map((v) => v.number)).toEqual(Array.from({ length: 100 }, (_, i) => 205 - i));
    expect(first.nextOlder).toBe(105);
    const second = (await versionHistory(db(), s.reader, s.id, 106))!;
    expect(second.versions.map((v) => v.number)).toEqual(Array.from({ length: 100 }, (_, i) => 105 - i));
    const last = (await versionHistory(db(), s.reader, s.id, 6))!;
    expect(last.versions.map((v) => v.number)).toEqual([5, 4, 3, 2, 1]);
    expect(last.nextOlder).toBeNull();
  });

  it("marks an AI write with its MCP session, and names who wrote each version", async () => {
    const s = await setting();
    const ai = await seedSpace(s.org, { members: [[s.editor.id, "manage"]] });
    const { id } = await createPage(db(), s.editor, { spaceId: ai.id, title: "Notes" });
    await db().update(spaces).set({ aiWritesDirectly: true }).where(eq(spaces.id, ai.id));
    const r = await writePage({ actor: { id: s.editor.id, kind: "person" }, organisationId: s.org.id, pageId: id, baseVersion: 1, markdown: "By Claude.\n", channel: "mcp", mcpSessionId: "mcs_session1", idempotencyKey: randomId() });
    expect(r).toMatchObject({ ok: true, version: 2 });
    const [latest, first] = (await versionHistory(db(), s.editor, id))!.versions;
    expect(latest).toMatchObject({ channel: "mcp", mcpSessionId: "mcs_session1", authors: ["Ada Editor"] });
    expect(isAiWrite(latest!)).toBe(true);
    expect(isAiWrite(first!)).toBe(false);
  });

  it("shows a version's credential flag to its authors, the space's managers and managers, and to no other reader", async () => {
    const s = await setting();
    const admin = await seedPerson(s.org, { role: "admin" });
    await s.save(s.other, `deploy key: ${TOKEN}\n`);
    const flag = async (who: Viewer) => (await versionHistory(db(), who, s.id))!.versions[0]!.credentialFlagged;
    expect(await flag(s.other)).toBe(true); // its author
    expect(await flag(s.editor)).toBe(true); // the space's manager
    expect(await flag(admin)).toBe(true); // an admin, who reads the org-wide space
    expect(await flag(s.reader)).toBe(false);
  });
});

describe("compare", () => {
  it("answers both versions' text for a doc, and nothing for a version that is not the page's own", async () => {
    const s = await setting();
    await s.save(s.editor, "The quick brown fox.\n");
    await s.save(s.other, "The slow brown fox.\n");
    expect(await compareVersions(db(), s.reader, s.id, 2, 3)).toMatchObject({ kind: "doc", before: "The quick brown fox.\n", after: "The slow brown fox.\n", from: { number: 2 }, to: { number: 3 } });
    expect(await compareVersions(db(), s.reader, s.id, 2, 9)).toBeNull();
    const elsewhere = await createPage(db(), s.editor, { spaceId: s.space.id, title: "Other" });
    expect(await compareVersions(db(), s.reader, elsewhere.id, 2, 3)).toBeNull();
  });

  it("over 2 MB of text a side, says so and reads neither text; each downloads unless it is flagged", async () => {
    const s = await setting();
    // Over the 2 MB doc cap, which the write path refuses: made the way an import of a long file makes it.
    const long = `${"word ".repeat(MAX_DIFF_BYTES / 5)}more\n`;
    await withPageLock(db(), s.id, (tx) => insertVersion(tx, { organisationId: s.org.id, pageId: s.id, markdown: long, authorIds: [s.editor.id], channel: "import" }));
    await s.save(s.editor, `Short, with ${TOKEN}\n`);
    const result = await compareVersions(db(), s.reader, s.id, 2, 3);
    expect(result).toMatchObject({ kind: "too-large" });
    expect(JSON.stringify(result).length).toBeLessThan(10_000);
    expect(await versionMarkdown(db(), s.reader, s.id, 2)).toMatchObject({ ok: true, number: 2, title: "Roadmap" });
    expect(await versionMarkdown(db(), s.reader, s.id, 3)).toEqual({ ok: false, reason: "flagged" });
  });

  it("leaves a file page's comparison to its extracted text, which is not compared yet", async () => {
    const s = await setting();
    const root = mkdtempSync(path.join(os.tmpdir(), "library-history-"));
    const store = volumeStore(root);
    try {
      const made = await uploadFilePage({ actor: as(s.editor), spaceId: s.space.id, fileName: "a.bin", body: chunks(randomBytes(32)) }, { store });
      if (!made.ok) throw new Error("upload failed");
      await uploadFileVersion({ actor: as(s.editor), organisationId: s.org.id, pageId: made.pageId, fileName: "b.bin", body: chunks(randomBytes(32)) }, { store });
      expect(await compareVersions(db(), s.reader, made.pageId, 1, 2)).toMatchObject({ kind: "unavailable", message: expect.stringMatching(/file's versions/) });
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});

describe("what changed since I last looked", () => {
  it("offers the comparison from the version a person last saw, once someone else has changed the page", async () => {
    const s = await setting();
    // A first visit has seen nothing before it.
    expect(await recordVisit(db(), s.reader, s.id)).toBeNull();
    // A person's own change since is nothing to tell them about.
    await recordVisit(db(), s.editor, s.id);
    await s.save(s.editor, "Mine.\n");
    expect(await changedSince(db(), s.editor, s.id, await recordVisit(db(), s.editor, s.id))).toBeNull();

    await s.save(s.other, "Theirs.\n");
    const last = await recordVisit(db(), s.reader, s.id);
    expect(last).toBe(1);
    expect(await changedSince(db(), s.reader, s.id, last)).toEqual({ from: 1, to: 3, by: ["Ada Editor", "Bea Other"] });
    // The visit moved their mark on: next time there is nothing new.
    expect(await changedSince(db(), s.reader, s.id, await recordVisit(db(), s.reader, s.id))).toBeNull();
  });
});
