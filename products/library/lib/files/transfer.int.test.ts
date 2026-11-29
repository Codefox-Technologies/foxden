import { createHash, randomBytes } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { eq } from "drizzle-orm";
import { afterAll, describe, expect, it } from "vitest";
import { getDb } from "@/lib/db/client";
import { spaceMembers, spaces, versions } from "@/lib/db/schema";
import { chunks } from "@/lib/test/pdf";
import { seedOrg, seedPerson, seedSpace } from "@/lib/test/shell-factories";
import { volumeStore } from "./store";
import { downloadByLink, mintDownload, mintUpload, TRANSFER_TTL_MS, uploadByLink, useTransfer } from "./transfer";
import { uploadFilePage } from "./upload";
import { aiSuggestsIn } from "@/lib/test/space-types";

/** Single-use transfer links (§12): one use, a short life, bound to a person, a page, a version and a direction. */
const db = () => getDb();
const root = mkdtempSync(path.join(os.tmpdir(), "library-transfer-"));
const store = volumeStore(root);
afterAll(() => rmSync(root, { recursive: true, force: true }));
const tokenOf = (url: string) => url.split("/api/transfer/")[1]!;
const sha = (b: Buffer) => createHash("sha256").update(b).digest("hex");

async function filePage() {
  const org = await seedOrg();
  // Where AI only proposes: types that say suggest, as 0049 left every install already there.
  await aiSuggestsIn(org.id);
  const person = await seedPerson(org);
  const space = await seedSpace(org, { members: [[person.id, "manage"]] });
  const bytes = randomBytes(1000);
  const made = await uploadFilePage({ actor: { ...person, kind: "person" }, spaceId: space.id, fileName: "deck.pdf", body: chunks(bytes) }, { store });
  if (!made.ok) throw new Error(made.message);
  return { org, person, space, pageId: made.pageId, bytes, actor: { id: person.id, kind: "person" as const } };
}

describe("transfer links", () => {
  it("downloads once, and never again", async () => {
    const f = await filePage();
    const minted = await mintDownload(db(), { actor: f.actor, organisationId: f.org.id, pageId: f.pageId, version: 1 });
    if (!minted.ok) throw new Error(minted.message);
    expect(minted.expiresAt.getTime() - Date.now()).toBeLessThanOrEqual(TRANSFER_TTL_MS);
    const blob = await downloadByLink(db(), tokenOf(minted.url));
    expect(blob).toMatchObject({ hash: sha(f.bytes), size: 1000, fileName: "deck.pdf" });
    expect(await downloadByLink(db(), tokenOf(minted.url))).toBeNull();
  });

  it("expires, and is only the direction it was made for", async () => {
    const f = await filePage();
    const minted = await mintDownload(db(), { actor: f.actor, organisationId: f.org.id, pageId: f.pageId, version: 1 });
    if (!minted.ok) throw new Error(minted.message);
    const token = tokenOf(minted.url);
    expect(await useTransfer(db(), token, "upload")).toBeNull();
    expect(await useTransfer(db(), token, "download", new Date(Date.now() + TRANSFER_TTL_MS + 1000))).toBeNull();
    expect(await useTransfer(db(), "x".repeat(43), "download")).toBeNull();
    // Still unused: the refusals spent nothing.
    expect(await useTransfer(db(), token, "download")).toMatchObject({ pageId: f.pageId, version: 1, actor: f.actor });
  });

  it("lets only one of two racing requests have it", async () => {
    const f = await filePage();
    const minted = await mintDownload(db(), { actor: f.actor, organisationId: f.org.id, pageId: f.pageId, version: 1 });
    if (!minted.ok) throw new Error(minted.message);
    const both = await Promise.all([useTransfer(db(), tokenOf(minted.url), "download"), useTransfer(db(), tokenOf(minted.url), "download")]);
    expect(both.filter(Boolean)).toHaveLength(1);
  });

  it("refuses a link once its person has lost the page", async () => {
    const f = await filePage();
    const minted = await mintDownload(db(), { actor: f.actor, organisationId: f.org.id, pageId: f.pageId, version: 1 });
    if (!minted.ok) throw new Error(minted.message);
    await db().delete(spaceMembers).where(eq(spaceMembers.spaceId, f.space.id));
    expect(await downloadByLink(db(), tokenOf(minted.url))).toBeNull();
  });

  it("uploads the next version once, against its base, where the person's AI writes directly", async () => {
    const f = await filePage();
    expect(await mintUpload(db(), { actor: f.actor, organisationId: f.org.id, pageId: f.pageId, baseVersion: 1, fileName: "deck v2.pdf" })).toMatchObject({ ok: false, reason: "proposals-only" });
    await db().update(spaces).set({ aiWritesDirectly: true }).where(eq(spaces.id, f.space.id));
    const minted = await mintUpload(db(), { actor: f.actor, organisationId: f.org.id, pageId: f.pageId, baseVersion: 1, fileName: "deck v2.pdf" });
    if (!minted.ok) throw new Error(minted.message);
    const next = randomBytes(2000);
    expect(await uploadByLink(db(), tokenOf(minted.url), chunks(next), { store })).toMatchObject({ ok: true, version: 2, hash: sha(next) });
    const [v2] = await db().select().from(versions).where(eq(versions.pageId, f.pageId)).orderBy(versions.number).offset(1);
    expect(v2).toMatchObject({ channel: "mcp", fileName: "deck v2.pdf", authorIds: [f.person.id] });
    expect(await uploadByLink(db(), tokenOf(minted.url), chunks(next), { store })).toBeNull();

    // A link minted against version 1 is refused once the page has moved on.
    const stale = await mintUpload(db(), { actor: f.actor, organisationId: f.org.id, pageId: f.pageId, baseVersion: 1, fileName: null });
    if (!stale.ok) throw new Error(stale.message);
    expect(await uploadByLink(db(), tokenOf(stale.url), chunks(randomBytes(10)), { store })).toMatchObject({ ok: false, reason: "stale-base", currentVersion: 2 });
  });

  it("never lets an agent read a flagged or unscanned version", async () => {
    const f = await filePage();
    const agent = await seedPerson(f.org, { kind: "agent" });
    await db().insert(spaceMembers).values({ organisationId: f.org.id, spaceId: f.space.id, userId: agent.id, spaceRight: "read" });
    const asAgent = { actor: { id: agent.id, kind: "agent" as const }, organisationId: f.org.id, pageId: f.pageId, version: 1 };
    // Not scanned yet, so flagged.
    expect(await mintDownload(db(), asAgent)).toMatchObject({ ok: false, reason: "flagged" });
    // A person may still: flagged is a boundary for what leaves, not for the space's own readers.
    expect((await mintDownload(db(), { ...asAgent, actor: f.actor })).ok).toBe(true);
    // Scanned clean, the agent may; flagged again before the link is used, the link reads nothing.
    await db().update(versions).set({ credentialFlagged: false }).where(eq(versions.pageId, f.pageId));
    const minted = await mintDownload(db(), asAgent);
    if (!minted.ok) throw new Error(minted.message);
    await db().update(versions).set({ credentialFlagged: true }).where(eq(versions.pageId, f.pageId));
    expect(await downloadByLink(db(), tokenOf(minted.url))).toBeNull();
  });
});
