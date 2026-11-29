import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { findCredentials, REDACTED } from "@codefox/shared/files/credentials.ts";
import { and, eq, sql } from "drizzle-orm";
import { afterAll, describe, expect, it } from "vitest";
import { getDb } from "@/lib/db/client";
import { withPageLock } from "@/lib/doc/log";
import { fileTexts, jobOutbox, versions } from "@/lib/db/schema";
import { chunks, makePdf, PNG } from "@/lib/test/pdf";
import { seedOrg, seedPerson, seedSpace } from "@/lib/test/shell-factories";
import { extractVersion } from "./extract";
import { createExtractor } from "./extractor";
import { volumeStore } from "./store";
import { search } from "@/lib/search/query";
import { uploadFilePage } from "./upload";

/**
 * Extraction (§5.4, §16.4) with the real reader: the shared extractor in its own process, as the
 * extractor service runs it. An unreadable file is never clean: it is `not-scanned`, with why, and stays
 * flagged, unless it is a picture or a film, which has no text to hold a credential (lib/files/types.ts).
 */
const db = () => getDb();
const root = mkdtempSync(path.join(os.tmpdir(), "library-extract-"));
const store = volumeStore(root);
afterAll(() => rmSync(root, { recursive: true, force: true }));

const SECRET = "Zebra-Lamp-4471";
/** Something shaped like a credential, as the scanner finds one. */
const TOKEN = "ghp_a1B2c3D4e5F6g7H8i9J0k1L2m3N4o5P6q7R8";
/** A zip's local file header: bytes the sniffer calls an archive. */
const ZIP = Buffer.concat([Buffer.from([0x50, 0x4b, 0x03, 0x04, 0x14, 0, 0, 0, 0, 0]), Buffer.alloc(64, 0)]);
/** An MP4's first box (`ftyp`, brand isom): bytes the sniffer calls a video. */
const MP4_HEAD = Buffer.from([0, 0, 0, 0x18, 0x66, 0x74, 0x79, 0x70, 0x69, 0x73, 0x6f, 0x6d, 0, 0, 2, 0, 0x69, 0x73, 0x6f, 0x6d, 0x6d, 0x70, 0x34, 0x31]);

async function upload(name: string, bytes: Buffer) {
  const org = await seedOrg();
  const person = await seedPerson(org);
  const space = await seedSpace(org, { members: [[person.id, "manage"]] });
  const made = await uploadFilePage({ actor: { ...person, kind: "person" }, spaceId: space.id, fileName: name, body: chunks(bytes) }, { store, maxBytes: 64 * 1024 * 1024 });
  if (!made.ok) throw new Error(made.message);
  const [v] = await db().select().from(versions).where(eq(versions.pageId, made.pageId));
  return { org, person, pageId: made.pageId, versionId: v!.id };
}

const textOf = async (versionId: string) => (await db().select().from(fileTexts).where(eq(fileTexts.versionId, versionId)))[0];
const flagged = async (versionId: string) => (await db().select({ f: versions.credentialFlagged }).from(versions).where(eq(versions.id, versionId)))[0]!.f;
const flagEvents = (versionId: string) =>
  db().select().from(jobOutbox).where(and(eq(jobOutbox.kind, "library.credential.flagged"), sql`${jobOutbox.payload}->>'versionId' = ${versionId}`));

describe("extraction", () => {
  it("takes the page lock before the version's row, as every writer of a page does", async () => {
    const { pageId, versionId } = await upload("held.pdf", makePdf(["Held while the page is locked"]));
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    let held!: () => void;
    const holding = new Promise<void>((r) => (held = r));
    // A writer holding the page (a purge, a new version) for a moment.
    const writer = withPageLock(db(), pageId, async () => {
      held();
      await gate;
    });
    await holding;
    const extraction = extractVersion(db(), store, versionId);
    await new Promise((r) => setTimeout(r, 1500)); // the read itself, in its child process, and then the wait
    expect(await textOf(versionId)).toBeUndefined();
    release();
    await writer;
    expect(await extraction).toMatchObject({ status: "scanned" });
    expect(await textOf(versionId)).toMatchObject({ status: "scanned" });
  });

  it("reads a PDF's text and clears the flag when it holds no credential", async () => {
    const { versionId } = await upload("plan.pdf", makePdf(["Quarterly plan for Apex", "Second page"]));
    expect(await flagged(versionId)).toBe(true); // unknown until read
    expect(await extractVersion(db(), store, versionId)).toMatchObject({ status: "scanned" });
    const row = await textOf(versionId);
    expect(row).toMatchObject({ status: "scanned", reason: null });
    expect(row!.text).toContain("Quarterly plan for Apex");
    expect(row!.text).toContain("Second page");
    expect(await flagged(versionId)).toBe(false);
    // Once only: a second run leaves it as it is.
    expect(await extractVersion(db(), store, versionId)).toBeNull();
  });

  it("makes a file findable by its title at once and by its text once read (§13.1)", async () => {
    const { person: viewer, versionId } = await upload("Apex offer.pdf", makePdf(["Kingfisher retainer terms"]));
    expect((await search(db(), viewer, "offer")).hits.map((h) => h.title)).toEqual(["Apex offer.pdf"]);
    expect((await search(db(), viewer, "kingfisher")).total).toBe(0);
    await extractVersion(db(), store, versionId);
    expect((await search(db(), viewer, "kingfisher")).hits.map((h) => h.title)).toEqual(["Apex offer.pdf"]);
  });

  it("flags a PDF holding a credential, keeps a marker where the value was, and tells its author", async () => {
    const line = `Staging login password: ${SECRET}`;
    expect(findCredentials(line).length).toBeGreaterThan(0);
    const { person, versionId } = await upload("handover.pdf", makePdf(["Handover notes", line]));
    await extractVersion(db(), store, versionId);
    const row = await textOf(versionId);
    expect(row!.status).toBe("scanned");
    expect(row!.text).not.toContain(SECRET);
    expect(row!.text).toContain(REDACTED);
    expect(await flagged(versionId)).toBe(true);
    const [event] = await flagEvents(versionId);
    expect(event!.payload).toMatchObject({ versionId, authorIds: [person.id], in: "file" });
    expect(JSON.stringify(event!.payload)).not.toContain(SECRET);
  });

  it.each([
    ["a scanned PDF (no text layer)", "scan.pdf", () => makePdf(["", ""]), "no-text-layer"],
    ["an archive", "bundle.zip", () => ZIP, "unsupported-type"],
    ["a file over the extractor's 10 MB", "huge.txt", () => Buffer.alloc(10 * 1024 * 1024 + 1, "a"), "too-large"],
  ])("marks %s not-scanned, and keeps it flagged", async (_what, name, bytes, reason) => {
    const { versionId } = await upload(name, bytes());
    await extractVersion(db(), store, versionId);
    expect(await textOf(versionId)).toMatchObject({ status: "not-scanned", reason, text: null });
    expect(await flagged(versionId)).toBe(true);
    expect(await flagEvents(versionId)).toEqual([]);
  });

  it.each([
    ["an image", "photo.png", () => PNG, "unsupported-type"],
    ["a video over the extractor's 10 MB", "talk.mp4", () => Buffer.concat([MP4_HEAD, Buffer.alloc(10 * 1024 * 1024, 0)]), "too-large"],
  ])("marks %s not-scanned, and holds nothing: a picture or a film has no text to hold a credential", async (_what, name, bytes, reason) => {
    const { versionId } = await upload(name, bytes());
    await extractVersion(db(), store, versionId);
    expect(await textOf(versionId)).toMatchObject({ status: "not-scanned", reason, text: null });
    expect(await flagged(versionId)).toBe(false);
  });

  it("reads an SVG with an XML prolog as text, and keeps it flagged when it holds a credential", async () => {
    const svg = (text: string) => Buffer.from(`<?xml version="1.0" encoding="UTF-8"?>\n<svg xmlns="http://www.w3.org/2000/svg"><text>${text}</text></svg>\n`);
    const clean = await upload("mark.svg", svg("Larkmoor"));
    await extractVersion(db(), store, clean.versionId);
    expect(await textOf(clean.versionId)).toMatchObject({ status: "scanned" });
    expect(await flagged(clean.versionId)).toBe(false);
    const keyed = await upload("keyed.svg", svg(TOKEN));
    await extractVersion(db(), store, keyed.versionId);
    expect(await textOf(keyed.versionId)).toMatchObject({ status: "scanned" });
    expect(await flagged(keyed.versionId)).toBe(true);
  });

  it("marks a file the reader cannot parse not-scanned as failed", async () => {
    const broken = Buffer.concat([Buffer.from("%PDF-1.4\n"), Buffer.alloc(2000, 0x41)]);
    const { versionId } = await upload("broken.pdf", broken);
    await extractVersion(db(), store, versionId);
    expect(await textOf(versionId)).toMatchObject({ status: "not-scanned", reason: "failed" });
    expect(await flagged(versionId)).toBe(true);
  });

  it("runs from the queue in the extractor service, and never takes another kind of job", async () => {
    const { versionId } = await upload("notes.txt", Buffer.from("Plain notes, nothing secret."));
    const extractor = createExtractor(db(), store, { concurrency: 2, retentionDays: 35, pollMs: 50 });
    const running = extractor.loop(db(), "test-extractor");
    for (let i = 0; i < 200 && !(await textOf(versionId)); i++) await new Promise((r) => setTimeout(r, 100));
    extractor.stop();
    await running;
    expect(await textOf(versionId)).toMatchObject({ status: "scanned", text: "Plain notes, nothing secret." });
    const job = await db().select().from(jobOutbox).where(and(eq(jobOutbox.kind, "library.file.extract"), sql`${jobOutbox.payload}->>'versionId' = ${versionId}`));
    expect(job[0]!.status).toBe("done");
    const taken = await db().select().from(jobOutbox).where(and(eq(jobOutbox.lockedBy, "test-extractor"), sql`${jobOutbox.kind} <> 'library.file.extract'`));
    expect(taken).toEqual([]);
  });
});
