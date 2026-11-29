/**
 * The export round trip (design §5.5, §17): "a test exports a space, imports it into a fresh install
 * and proves the two are equivalent, item by item. That test is what makes 'you can leave' true."
 *
 * The source is built through the product's own paths (pages, the write path on five channels,
 * uploads, a doc image, links of every kind, a rename, a trashed page, a client space, a flagged doc
 * and an unreadable file), exported, and imported into a second database and file store migrated
 * from nothing. Then every version, blob, link and search answer is compared.
 *
 * Phase 2's records (`library-export.v2`, lib/export/records.ts) get the same, in two worlds: a deal
 * room exported by its space's manager (artifacts with their files, a cut and a sandbox flag, a PDF and
 * its render provenance, shares of every kind and their views, a room with its look, join link, items,
 * publications and invitees, visits with their items and pages, a question, every built-in gate step
 * taken, a source outside Library's events and states, a Corsac document, Fennec's links), and the old
 * data room moved in, exported by an admin with the organisation's brand and presets. Every row of
 * every record is compared, the few the archive cannot carry are named, and the links still open.
 *
 * Phase 3's (`library-export.v3`) the same, in a team space working together: comments on a passage, a
 * page and a PDF's page, with mentions, replies, a resolve and a delete; a suggestion accepted change by
 * change with a review thread, and a draft; templates; watches; an AI session and its revert; each
 * person's notice settings and the organisation's defaults; the space's settings. What may not leave stays
 * behind and is listed, nobody is told anything by the import, and an archive made before 0034 with two
 * versions of one name imports named as 0034 names them.
 *
 * Phase 4's (`library-export.v4`) the same, in an organisation using Ask and the suite: Ask switched off and two
 * products' links on, a space Ask may not read, a page linking a Fennec deal, an Arctic meeting and a Corsac
 * document by id, an answer saved from Ask, and a room showing a Corsac signed document by reference with a visit
 * that was shown it. The switches, the space's setting, the reference with its hash, the visit's hash and the link
 * map's records come across; Ask's log never leaves; and a v3 archive still imports.
 */
import { createHash, randomBytes } from "node:crypto";
import { createWriteStream, mkdirSync, readFileSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { pipeline } from "node:stream/promises";
import { gunzipSync } from "node:zlib";
import { and, asc, eq, getTableColumns, inArray, isNotNull, sql } from "drizzle-orm";
import type { PgColumn, PgTable } from "drizzle-orm/pg-core";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

// Before any module reads the environment: mail and PDF export are on (nothing is ever sent: the
// renderer is a fake handed in, and mail goes to the gate's stand-in), and the file store is this test's.
const filesDir = vi.hoisted(() => {
  const dir = `${process.env.TMPDIR ?? "/tmp"}/library-archive-int-${process.pid}`;
  process.env.LIBRARY_FILES_DIR = dir;
  process.env.LIBRARY_RENDERER_URL = "http://renderer.invalid:3482";
  process.env.RESEND_API_KEY = "re_test_not_a_key";
  process.env.LIBRARY_EMAIL_FROM = "Library <library@example.test>";
  return dir;
});
mkdirSync(filesDir, { recursive: true });
afterAll(() => rmSync(filesDir, { recursive: true, force: true }));

import { getDb, type Db } from "@/lib/db/client";
import {
  artifactAssets,
  artifactMeta,
  blobRefs,
  blobs,
  commentThreads,
  digests,
  jobOutbox,
  organisations,
  textMentions,
  corsacDocuments,
  fennecDocuments,
  fennecGateDocuments,
  fennecRooms,
  frameTokens,
  invitees,
  links,
  notifications,
  pages,
  roomPublications,
  roomQuestions,
  suiteFilings,
  rooms as roomsTable,
  shareCodes,
  shareSessions,
  shares as sharesTable,
  spaceMembers,
  spaces,
  spaceTypes,
  users,
  versions,
} from "@/lib/db/schema";
import { memberFrame } from "@/lib/artifacts/frames";
import { saveArtifact } from "@/lib/artifacts/write";
import { markUntrusted } from "@/lib/write/untrusted";
import { recordSentOutside, withdrawSentOutside } from "@/lib/history/sent-outside";
import { startExport } from "@/lib/export/export";
import { keyOf, RECORDS, type RecordSpec } from "@/lib/export/records";
import { recordSources } from "@/lib/history/made-from";
import { TarWriter } from "@/lib/export/tar";
import { blobStore } from "@/lib/files/store";
import { newId } from "@/lib/ids";
import { importDataRoom, readDataRoomMap, readOldDatabase } from "@/lib/import/data-room";
import { requestCode } from "@/lib/outsiders/verify";
import { passStep } from "@/lib/outsiders/session";
import { setBrand, setBrandLogo } from "@/lib/render/brand";
import { requestRender, runRender } from "@/lib/render/jobs";
import { isOldAdminToken, tokenHash } from "@/lib/rooms/aliases";
import { decide } from "@/lib/rooms/gate/decide";
import { gateView } from "@/lib/rooms/gate/engine";
import { applyFact } from "@/lib/rooms/gate/events";
import { addStep, decideApproval, waitingAsks } from "@/lib/rooms/gate/manage";
import { STEPS } from "@/lib/rooms/gate/steps";
import { acceptTermsAs, answerAs, askToBeLetIn, checkGateCode, requestGateCode, type Taker } from "@/lib/rooms/gate/visit";
import { revokeInvitee } from "@/lib/rooms/invitees";
import { replyToQuestion } from "@/lib/rooms/visits/questions";
import { addItem, removeItem } from "@/lib/rooms/items";
import { publishVersion } from "@/lib/rooms/publish";
import { makeJoinLink, roomById, setPreset, setRoomLogo, setRoomLook, setRoomsMayShow, updateRoomSettings } from "@/lib/rooms/rooms";
import { openVisit, visitRoom } from "@/lib/rooms/visitor";
import { setRoomAlerts } from "@/lib/rooms/visits/settings";
import { logView } from "@/lib/shares/views";
import { visitLink } from "@/lib/shares/visit";
import { createShare } from "@/lib/shares/write";
import { setAllowOutsideSharing } from "@/lib/spaces/write";
import { PNG_BYTES, seedArtifact } from "@/lib/test/artifacts";
import { FIXTURE_DIR, MAP_PATH, seedDataRoomWorld } from "@/lib/test/data-room";
import { codeIn, fakeSource, mailbox } from "@/lib/test/gate";
import { asBefore0096, writeDoc } from "@/lib/test/rooms";
import { post, readFor, seedVisitWorld, type Clock } from "@/lib/test/visits";
import { extractVersion } from "@/lib/files/extract";
import type { BlobStore } from "@/lib/files/store";
import { uploadDocImage, uploadFilePage, uploadFileVersion } from "@/lib/files/upload";
import { rewriteLinksTo } from "@/lib/links/rename";
import { createPage, renamePage, trashPage } from "@/lib/pages/write";
import { search } from "@/lib/search/query";
import { createSpace, setAiWritesDirectly, setMemberRight } from "@/lib/spaces/write";
import type { Viewer } from "@/lib/spaces/access";
import { chunks, makePdf, PNG } from "@/lib/test/pdf";
import { seedOrg, seedPerson, seedSpace } from "@/lib/test/shell-factories";
import { nameVersion } from "@/lib/write/versions";
import { restoreVersion, writePage } from "@/lib/write/write";
import { currentRun, recordNamedSession } from "@/lib/ai-sessions/register";
import { revertSession } from "@/lib/ai-sessions/revert";
import { addComment, deleteComment, reply, setResolved } from "@/lib/comments/write";
import { withPageLock } from "@/lib/doc/log";
import { setNoticeSettings, setTopicChoices } from "@/lib/notifications/choices";
import { setOrganisationDefaults } from "@/lib/notifications/defaults";
import { CONSUMED_EVENTS } from "@/lib/outbox/jobs";
import { versionCreated } from "@/lib/outbox/handlers/notices";
import { clearNotices, decide as decideChanges, doc, propose, setting, suggest, type Setting } from "@/lib/proposals/test-fixtures";
import { startReviewThread } from "@/lib/proposals/threads";
import { proposeEdit } from "@/lib/proposals/write";
import { setGraphColour, setSpaceCollaboration } from "@/lib/spaces/write";
import { setTemplateScope } from "@/lib/templates/mark";
import { setOfferOrganisationTemplates } from "@/lib/templates/settings";
import { runNoticeLane } from "@/lib/test/notices";
import { setPageWatch, setSpaceWatch } from "@/lib/watches/watch";
import { insertVersion } from "@/lib/write/versions";
import { FORMAT } from "@/lib/export/archive";
import { ask } from "@/lib/ask/answer";
import { saveAnswer } from "@/lib/ask/save";
import { savedAnswers } from "@/lib/ask/saved";
import { fakeGateway } from "@/lib/ask/test-gateway";
import { askAnswers, roomEvents, roomItems, visitItems, visits as visitsTable } from "@/lib/db/schema";
import { invite } from "@/lib/rooms/invitees";
import { createRoom } from "@/lib/rooms/rooms";
import { setAskOn, setAskReads, setSuiteLinks } from "@/lib/suite/settings";
import { ensurePersonalSpace } from "@/lib/auth/provision";
import { importArchive, type ArchiveImportReport } from "./archive";
import { firstAdmin, freshInstall, freshStore, removeTemp, tempDir, type FreshInstall } from "./test-fixtures";

const db = () => getDb();
let key = 0;
const k = () => `rt-${++key}-${Date.now()}`;

async function readBytes(store: BlobStore, hash: string): Promise<Buffer> {
  const parts: Buffer[] = [];
  for await (const c of await store.read(hash)) parts.push(c as Buffer);
  return Buffer.concat(parts);
}

async function extractAll(d: Db, store: BlobStore, organisationId: string): Promise<void> {
  const rows = await d.select({ id: versions.id }).from(versions).where(and(eq(versions.organisationId, organisationId), isNotNull(versions.blobHash)));
  for (const r of rows) await extractVersion(d, store, r.id);
}

describe("export and import, round trip (§5.5)", () => {
  const source = freshStore();
  const target = freshStore();
  let fresh: FreshInstall;
  let admin: Viewer & { email: string };
  let importer: Viewer & { email: string };
  let report: ArchiveImportReport;
  const ids: Record<string, string> = {};
  const as = (id: string) => (id === admin.id ? importer.id : id);

  beforeAll(async () => {
    // The source: a team space and a client space, everything made the way the product makes it.
    const org = await seedOrg();
    admin = await seedPerson(org, { role: "admin", name: "Ada Admin" });
    const writer = await seedPerson(org, { name: "Wes Writer" });
    const actor = { id: admin.id, kind: "person" as const };
    const team = await createSpace(db(), admin, { name: "Handbook", kind: "team", visibility: "org" });
    await setMemberRight(db(), admin, team.id, writer.id, "edit");
    await setAiWritesDirectly(db(), admin, team.id, true);
    const client = await createSpace(db(), admin, { name: "Apex Rigging", kind: "client", visibility: "org", fennecCompanyId: "cmp_apex_roundtrip" });
    ids.team = team.id;
    ids.client = client.id;
    const write = (by: { id: string }, pageId: string, base: number | null, markdown: string, channel: "import" | "mcp" | "sync", extra: { mcpSessionId?: string; note?: string } = {}) =>
      writePage({ actor: { id: by.id, kind: "person" }, organisationId: org.id, pageId, baseVersion: base, markdown, channel, idempotencyKey: k(), ...extra }).then((r) => {
        if (!r.ok) throw new Error(r.message);
        return r;
      });

    const root = await createPage(db(), admin, { spaceId: team.id, title: "Onboarding" });
    const policies = await createPage(db(), admin, { spaceId: team.id, parentId: root.id, title: "Policies" });
    const leave = await createPage(db(), admin, { spaceId: team.id, parentId: policies.id, title: "Leave policy" });
    Object.assign(ids, { root: root.id, policies: policies.id, leave: leave.id });
    await write(writer, policies.id, 1, "# Policies\n\nRead [[Onboarding]] first.\n\n## Leave\n\nAsk your lead.\n", "sync");
    const image = await uploadDocImage({ actor, organisationId: org.id, pageId: leave.id, body: chunks(PNG) }, { store: source });
    if (!image.ok) throw new Error(image.message);
    ids.image = image.hash;
    await write(admin, leave.id, 1, `Leave is 25 days a year.\n\n![chart](${image.url})\n\nSee [[Policies#Leave]].\n`, "import");
    await write(admin, root.id, 1, `# Onboarding\n\nStart with [[Policies]], then [[${client.slug}:Proposal]]. Not yet: [[Nowhere yet]].\n`, "import", { note: "From the old wiki" });
    await write(admin, root.id, 2, `# Onboarding\n\nStart with [[Policies]], then [[${client.slug}:Proposal]]. Not yet: [[Nowhere yet]].\n\nA line from Claude.\n`, "mcp", { mcpSessionId: "mcs_roundtrip" });
    const restored = await restoreVersion({ actor, organisationId: org.id, pageId: root.id, version: 2, baseVersion: 3, idempotencyKey: k() });
    expect(restored).toMatchObject({ ok: true, version: 4 });
    expect(await nameVersion({ actor, organisationId: org.id, pageId: root.id, version: 2, name: "First cut" })).toEqual({ ok: true });
    await renamePage(db(), admin, policies.id, "Policies and leave");
    await rewriteLinksTo(db(), admin, policies.id);

    const old = await createPage(db(), admin, { spaceId: team.id, title: "Old notes" });
    await write(admin, old.id, 1, "Old notes about onboarding, kept for a while.\n", "import");
    await trashPage(db(), admin, old.id);
    ids.old = old.id;

    const keys = await createPage(db(), admin, { spaceId: team.id, title: "Keys" });
    await write(admin, keys.id, 1, "The deploy key is AKIAIOSFODNN7EXAMPLE, for now.\n", "import");
    ids.keys = keys.id;

    const pdf = await uploadFilePage({ actor: { ...admin, kind: "person" }, spaceId: team.id, fileName: "Proposal.pdf", body: chunks(makePdf(["Proposal first cut"])) }, { store: source });
    if (!pdf.ok) throw new Error(pdf.message);
    const v2 = await uploadFileVersion({ actor, organisationId: org.id, pageId: pdf.pageId, fileName: "Proposal v2.pdf", body: chunks(makePdf(["Proposal second cut with pricing"])), baseVersion: 1 }, { store: source });
    expect(v2).toMatchObject({ ok: true, version: 2 });
    const diagram = await uploadFilePage({ actor: { ...admin, kind: "person" }, spaceId: team.id, fileName: "diagram.png", body: chunks(PNG) }, { store: source });
    if (!diagram.ok) throw new Error(diagram.message);
    Object.assign(ids, { pdf: pdf.pageId, diagram: diagram.pageId });

    const dataRoom = await createPage(db(), admin, { spaceId: client.id, title: "Data room", folder: true });
    ids.dataRoom = dataRoom.id;
    const proposal = await createPage(db(), admin, { spaceId: client.id, title: "Proposal" });
    await write(admin, proposal.id, 1, "Apex proposal for the rigging line, see [[Onboarding]] in the handbook.\n", "import");
    const nda = await uploadFilePage({ actor: { ...admin, kind: "person" }, spaceId: client.id, fileName: "NDA.pdf", body: chunks(makePdf(["Mutual non disclosure"])) }, { store: source });
    if (!nda.ok) throw new Error(nda.message);
    ids.proposal = proposal.id;
    // A PDF marked a rendition of a doc in its space (0078), as an importer or mark_rendition marks one.
    await db().update(pages).set({ renditionOf: proposal.id }).where(eq(pages.id, nda.pageId));
    ids.nda = nda.pageId;
    await extractAll(db(), source, org.id);

    // Out, then into a fresh install whose first admin is the same person under a new id.
    const file = path.join(tempDir(), "out.tar.gz");
    const started = await startExport({ viewer: admin, scope: { kind: "organisation" } }, { store: source });
    if (!started.ok) throw new Error(started.message);
    expect(started.fileName).toMatch(/^library-organisation-\d{4}-\d{2}-\d{2}\.tar\.gz$/);
    await pipeline(started.stream, createWriteStream(file));

    fresh = await freshInstall();
    importer = await firstAdmin(fresh.db, { email: admin.email, name: "Ada Admin" });
    const imported = await importArchive({ importer, file }, { db: fresh.db, store: target });
    if (!imported.ok) throw new Error(imported.message);
    report = imported;
    await extractAll(fresh.db, target, importer.organisationId);
  }, 120_000);

  afterAll(async () => {
    await fresh?.drop();
    removeTemp();
  });

  it("imports everything and says so", () => {
    expect(report.problems).toEqual([]);
    expect(report.people).toEqual({ matched: 1, created: 1, wereAdmins: [], elsewhere: [] });
    expect(report.spaces.map((s) => [s.id, s.outcome])).toEqual(expect.arrayContaining([[ids.team, "created"], [ids.client, "created"]]));
    expect(report.spaces).toHaveLength(2);
    expect(report.pages).toEqual({ imported: 10, existing: 0, skipped: 0 });
    expect(report.links.missing).toBe(0);
  });

  it("keeps every space, its members and its settings", async () => {
    const shape = async (d: Db, org: string, map: (id: string) => string) => {
      const rows = await d.select().from(spaces).where(eq(spaces.organisationId, org)).orderBy(spaces.id);
      const members = await d.select().from(spaceMembers).where(eq(spaceMembers.organisationId, org));
      // A type is each organisation's own row (0043): the same type is the same key.
      const keyOf = new Map((await d.select({ id: spaceTypes.id, key: spaceTypes.key }).from(spaceTypes).where(eq(spaceTypes.organisationId, org))).map((t) => [t.id, t.key]));
      return rows.map(({ organisationId: _, createdBy, typeId, ...s }) => ({
        ...s,
        type: typeId && keyOf.get(typeId),
        createdBy: createdBy && map(createdBy),
        members: members.filter((m) => m.spaceId === s.id).map((m) => [map(m.userId), m.spaceRight]).sort(),
      }));
    };
    expect(await shape(fresh.db, importer.organisationId, (x) => x)).toEqual(await shape(db(), admin.organisationId, as));
  });

  it("keeps every page and every version that may leave, item by item: content, authors, channel, time, name, note", async () => {
    const pagesOf = async (d: Db, org: string) => (await d.select().from(pages).where(eq(pages.organisationId, org)).orderBy(pages.id)).map(({ organisationId: _, ...p }) => p);
    expect(await pagesOf(fresh.db, importer.organisationId)).toEqual(await pagesOf(db(), admin.organisationId));
    // A folder that holds nothing yet is still one after the round trip (0017).
    expect((await pagesOf(fresh.db, importer.organisationId)).find((p) => p.id === ids.dataRoom)).toMatchObject({ madeAsFolder: true });
    // A rendition is still its doc's (0078).
    expect((await pagesOf(fresh.db, importer.organisationId)).find((p) => p.id === ids.nda)).toMatchObject({ renditionOf: ids.proposal });

    const withheld = new Set(report.withheld.map((w) => w.versionId));
    const versionsOf = async (d: Db, org: string, map: (id: string) => string) =>
      (await d.select().from(versions).where(eq(versions.organisationId, org)).orderBy(versions.pageId, versions.number))
        .filter((v) => !withheld.has(v.id))
        .map(({ organisationId: _, authorIds, ...v }) => ({ ...v, authorIds: authorIds.map(map) }));
    const before = await versionsOf(db(), admin.organisationId, as);
    const after = await versionsOf(fresh.db, importer.organisationId, (x) => x);
    expect(after).toEqual(before);
    expect(new Set(before.map((v) => v.channel))).toEqual(new Set(["editor", "import", "mcp", "sync", "restore", "rename"]));
    expect(before.find((v) => v.pageId === ids.root && v.number === 2)).toMatchObject({ name: "First cut", note: "From the old wiki" });
  });

  it("withholds what may not leave and reports each, never dropping one silently", async () => {
    const flagged = await db()
      .select({ id: versions.id, pageId: versions.pageId })
      .from(versions)
      .where(and(eq(versions.organisationId, admin.organisationId), eq(versions.credentialFlagged, true)));
    const versionsHeld = report.withheld.filter((w) => !w.image);
    expect(versionsHeld.map((w) => w.versionId).sort()).toEqual(flagged.map((f) => f.id).sort());
    // A picture is never held for not being scanned (lib/files/types.ts): the PNG uploaded as a file goes, and so
    // does the same PNG in a doc.
    expect(Object.fromEntries(versionsHeld.map((w) => [w.pageId, w.reason]))).toEqual({ [ids.keys]: "credential-flagged" });
    expect(report.withheld.filter((w) => w.image)).toEqual([]);
    const there = await fresh.db.select({ id: versions.id }).from(versions).where(inArray(versions.id, flagged.map((f) => f.id)));
    expect(there).toEqual([]);
    // The credential is nowhere in the fresh install's text or index.
    const leaked = await fresh.db.execute(sql`SELECT 1 FROM versions WHERE markdown LIKE '%AKIAIOSFODNN7EXAMPLE%' UNION ALL SELECT 1 FROM page_search WHERE body LIKE '%AKIAIOSFODNN7EXAMPLE%'`);
    expect(leaked).toHaveLength(0);
  });

  it("brings every blob any version or page uses that may leave, byte for byte", async () => {
    const refsOf = async (d: Db, org: string) =>
      (await d.select({ hash: blobRefs.hash, versionId: blobRefs.versionId, pageId: blobRefs.pageId }).from(blobRefs).where(eq(blobRefs.organisationId, org)))
        .map((r) => `${r.versionId ?? r.pageId}:${r.hash}`)
        .sort();
    const withheld = new Set(report.withheld.map((w) => (w.image ? `${w.versionId ?? w.pageId}:${w.image}` : w.versionId)));
    const before = (await refsOf(db(), admin.organisationId)).filter((r) => !withheld.has(r.split(":")[0]!) && !withheld.has(r));
    const after = await refsOf(fresh.db, importer.organisationId);
    expect(after).toEqual(before);
    const hashes = [...new Set(after.map((r) => r.split(":")[1]!))];
    expect(hashes.length).toBe(4); // two proposal cuts, the NDA, and the PNG the doc shows and the diagram is
    for (const hash of hashes) {
      const bytes = await readBytes(target, hash);
      expect(createHash("sha256").update(bytes).digest("hex")).toBe(hash);
      expect(bytes.equals(await readBytes(source, hash))).toBe(true);
    }
    const rowsOf = (d: Db) => d.select({ hash: blobs.hash, size: blobs.size, contentType: blobs.contentType }).from(blobs).where(inArray(blobs.hash, hashes)).orderBy(blobs.hash);
    expect(await rowsOf(fresh.db)).toEqual(await rowsOf(db()));
  });

  it("resolves every link the same way", async () => {
    const linksOf = async (d: Db, org: string) =>
      (await d.select().from(links).where(eq(links.organisationId, org)).orderBy(asc(links.fromPageId), asc(links.ordinal))).map(({ organisationId: _, ...l }) => l);
    const before = await linksOf(db(), admin.organisationId);
    expect(before.length).toBeGreaterThanOrEqual(6);
    expect(before.some((l) => l.toPageId === null)).toBe(true);
    expect(before.some((l) => l.targetSpaceId === ids.client && l.toPageId === ids.proposal)).toBe(true);
    expect(await linksOf(fresh.db, importer.organisationId)).toEqual(before);
  });

  it("is found by search the same way", async () => {
    const found = async (d: Db, viewer: Viewer, q: string) => {
      const r = await search(d, viewer, q);
      return { hits: r.hits.map((h) => h.id).sort(), notSearchable: r.notSearchable.map((n) => n.id).sort() };
    };
    for (const q of ["onboarding", "policies", "proposal", "pricing", "leave", "disclosure", "claude"]) {
      const before = await found(db(), admin, q);
      expect(await found(fresh.db, importer, q), q).toEqual(before);
    }
    expect((await found(fresh.db, importer, "pricing")).hits).toEqual([ids.pdf]);
    // An image has no text to search, here and there alike: it went with the archive, and is listed as not searchable.
    expect(await found(db(), admin, "diagram")).toEqual({ hits: [], notSearchable: [ids.diagram] });
    expect(await found(fresh.db, importer, "diagram")).toEqual({ hits: [], notSearchable: [ids.diagram] });
  });

  it("is idempotent: a second run imports nothing and changes nothing", async () => {
    const count = async () => (await fresh.db.execute(sql`SELECT (SELECT count(*) FROM pages)::int AS p, (SELECT count(*) FROM versions)::int AS v, (SELECT count(*) FROM spaces)::int AS s`))[0];
    const before = await count();
    const file = path.join(tempDir(), "again.tar.gz");
    const started = await startExport({ viewer: admin, scope: { kind: "organisation" } }, { store: source });
    if (!started.ok) throw new Error(started.message);
    await pipeline(started.stream, createWriteStream(file));
    const again = await importArchive({ importer, file }, { db: fresh.db, store: target });
    expect(again).toMatchObject({ ok: true, pages: { imported: 0, existing: 10, skipped: 0 }, problems: [] });
    expect(await count()).toEqual(before);
  });

  it("finishes the link map on a run after one that stopped before it", async () => {
    // A run that stopped after making the pages and before the link map leaves each link as its page's
    // indexing resolved it, which can differ from the archive: here, one resolved to nothing.
    const [link] = await fresh.db.select().from(links).where(and(eq(links.organisationId, importer.organisationId), eq(links.fromPageId, ids.root), isNotNull(links.toPageId))).limit(1);
    await fresh.db.update(links).set({ toPageId: null }).where(and(eq(links.fromPageId, link!.fromPageId), eq(links.ordinal, link!.ordinal)));
    const file = path.join(tempDir(), "resume.tar.gz");
    const started = await startExport({ viewer: admin, scope: { kind: "organisation" } }, { store: source });
    if (!started.ok) throw new Error(started.message);
    await pipeline(started.stream, createWriteStream(file));
    const again = await importArchive({ importer, file }, { db: fresh.db, store: target });
    expect(again).toMatchObject({ ok: true, pages: { imported: 0, existing: 10, skipped: 0 }, links: { reconciled: 1 } });
    const [after] = await fresh.db.select({ to: links.toPageId }).from(links).where(and(eq(links.fromPageId, link!.fromPageId), eq(links.ordinal, link!.ordinal)));
    expect(after!.to).toBe(link!.toPageId);
  });

  it("refuses a damaged archive before writing anything", async () => {
    const file = path.join(tempDir(), "damaged.tar.gz");
    const started = await startExport({ viewer: admin, scope: { kind: "space", spaceId: ids.client } }, { store: source });
    if (!started.ok) throw new Error(started.message);
    await pipeline(started.stream, createWriteStream(file));
    // Rewrite one entry's bytes inside the tar, keeping it a valid tar and a valid gzip.
    const { gunzipSync, gzipSync } = await import("node:zlib");
    const { readFileSync, writeFileSync } = await import("node:fs");
    const tar = gunzipSync(readFileSync(file));
    const at = tar.indexOf("Apex proposal for the rigging line");
    expect(at).toBeGreaterThan(0);
    tar.write("Apex PROPOSAL", at, "utf8");
    writeFileSync(file, gzipSync(tar));
    const other = await firstAdmin(fresh.db);
    const refused = await importArchive({ importer: other, file }, { db: fresh.db, store: target });
    expect(refused).toMatchObject({ ok: false, reason: "invalid", message: expect.stringMatching(/does not match the manifest/) });
    const [n] = await fresh.db.select({ n: sql<number>`count(*)::int` }).from(spaces).where(eq(spaces.organisationId, other.organisationId));
    expect(n!.n).toBe(0);
    expect(await fresh.db.select({ id: users.id }).from(users).where(eq(users.organisationId, other.organisationId))).toHaveLength(1);
  });
});

// ---------------------------------------------------------------------------------------------------
// Phase 2's records (library-export.v2).

/** Every record, and the two artifact tables a version carries, as rows: no organisation, people as `map` says, in key order. */
const ARTIFACT_TABLES: Array<Pick<RecordSpec, "name" | "table" | "key" | "people" | "peopleInJson">> = [
  { name: "artifact-assets", table: artifactAssets as PgTable, key: ["versionId", "path"], people: [] },
  { name: "artifact-meta", table: artifactMeta as PgTable, key: ["versionId"], people: [] },
];
type Rows = Record<string, Array<Record<string, unknown>>>;
async function recordsOf(d: Db, org: string, map: (id: string) => string): Promise<Rows> {
  const out: Rows = {};
  for (const spec of [...RECORDS, ...ARTIFACT_TABLES]) {
    const cols = getTableColumns(spec.table) as Record<string, PgColumn>;
    const rows = (await d.select().from(spec.table).where(eq(cols.organisationId!, org))) as Array<Record<string, unknown>>;
    out[spec.name] = rows
      .map(({ organisationId: _, ...r }) => {
        // What the export clears arrives cleared (a link's sealed token, 0044): compared as the archive carries it.
        for (const c of (spec as Pick<RecordSpec, "drop">).drop ?? []) r[c] = null;
        for (const p of spec.people) if (typeof r[p.col] === "string") r[p.col] = map(r[p.col] as string);
        for (const p of spec.peopleInJson ?? []) {
          const json = r[p.col] as Record<string, unknown> | null;
          if (json && typeof json[p.key] === "string") r[p.col] = { ...json, [p.key]: map(json[p.key] as string) };
        }
        return r;
      })
      .sort((a, b) => keyOf(a, spec.key).localeCompare(keyOf(b, spec.key)));
  }
  return out;
}

/** What never leaves (lib/export/records.ts): none of it is in an import. */
async function neverCarried(d: Db, org: string) {
  const n = async (t: PgTable) => (await d.select().from(t).where(eq((getTableColumns(t) as Record<string, PgColumn>).organisationId!, org))).length;
  return { shareCodes: await n(shareCodes), shareSessions: await n(shareSessions), frameTokens: await n(frameTokens), notifications: await n(notifications) };
}

async function exportFile(viewer: Viewer, scope: { kind: "space"; spaceId: string } | { kind: "organisation" }, store: ReturnType<typeof blobStore>): Promise<string> {
  const file = path.join(tempDir(), "phase2.tar.gz");
  const started = await startExport({ viewer, scope }, { store });
  if (!started.ok) throw new Error(started.message);
  await pipeline(started.stream, createWriteStream(file));
  return file;
}

/** Rows per record in each world's source: together they must leave no record unexercised. */
const covered: Record<string, number> = {};
const cover = (rows: Rows) => {
  for (const [name, list] of Object.entries(rows)) covered[name] = (covered[name] ?? 0) + list.length;
};

const BROCHURE = `<!doctype html><html><head><link rel="stylesheet" href="style.css"></head><body>
<section data-section="intro" id="intro"><h1>Hello <span data-reader-field="first_name">there</span></h1><img src="logo.png" alt="Codefox"></section>
<section data-section="work" id="work"><h2>Our work</h2><p>Twelve weeks, one record.</p></section>
</body></html>`;
const tokenOf = (link: string) => link.split("/").filter(Boolean).pop()!;

describe("phase 2's records, round trip: a deal room, exported by its space's manager", () => {
  const db2 = () => getDb();
  const source = blobStore();
  const target = freshStore();
  let fresh: FreshInstall;
  let importer: Viewer & { email: string };
  let report: ArchiveImportReport;
  let w: Awaited<ReturnType<typeof seedVisitWorld>>;
  const t: Record<string, string> = {};
  const fake = fakeSource();
  const kinds = [...STEPS, fake.kind];
  let before: Rows;

  beforeAll(async () => {
    const db = db2();
    const box = await mailbox();
    w = await seedVisitWorld();
    const owner = w.owner;
    const colleague = await seedPerson(w.org, { name: "Cole Colleague" });
    // Who lets visitors in: someone already on the importing install under another id, so the archive's id is mapped.
    const partner = await seedPerson(w.org, { name: "Pat Partner" });
    await db.insert(spaceMembers).values({ organisationId: w.org.id, spaceId: w.space.id, userId: partner.id, spaceRight: "edit" });
    t.partner = partner.id;
    t.partnerEmail = partner.email;
    const clock: Clock = { t: Date.now() - 3 * 3600_000 };

    // Visits: two people reading, one asking (open, beat, ask, as the browser calls them).
    const sid = await readFor(w, clock, w.tokens.willem, { item: w.items.who, seconds: 45, section: "what-we-do", depth: 0.5 });
    await readFor(w, clock, w.tokens.willem, { sid, item: w.items.deck, seconds: 30, section: "2" });
    await post(clock, w.tokens.willem, "ask", { sid, item: w.items.deck, section: "2", body: "What does page two cost?" });
    // Answered in the room (0045), by the room's owner: the reply and its mark travel with the question.
    const [question] = await db.select({ id: roomQuestions.id }).from(roomQuestions).where(and(eq(roomQuestions.roomId, w.roomId), eq(roomQuestions.body, "What does page two cost?")));
    await replyToQuestion(db, owner, question!.id, "Page two is the twelve-week price.");
    await readFor(w, clock, w.tokens.zia, { item: w.items.home, seconds: 20, section: "hello" });

    // An artifact with a stylesheet and an image, a second version saved as the open cut (the cut a generator gives over MCP), the first flagged by its frame.
    const brochure = await seedArtifact(owner, w.space.id, { title: "Brochure", html: BROCHURE, files: [{ path: "style.css", bytes: Buffer.from("h1 { color: #123456 }") }, { path: "logo.png", bytes: PNG_BYTES }] }, { store: source });
    const second = await saveArtifact(
      { actor: { id: owner.id, kind: "person" }, viewer: owner, target: { pageId: brochure.pageId, baseVersion: 1 }, html: BROCHURE.replace("Twelve weeks", "Ten weeks"), channel: "editor", sourceCommit: "a".repeat(40), cut: { cut: "open", audience: "Apex Rigging", otherCutPageId: w.deckLocked } },
      { store: source },
    );
    if (!second.ok) throw new Error(second.message);
    // Its second version saved from outside text (0050): the mark travels with the version.
    await markUntrusted(db, { organisationId: owner.organisationId, pageId: brochure.pageId, version: 2 }, "document");
    const [v1] = await db.select({ id: versions.id }).from(versions).where(and(eq(versions.pageId, brochure.pageId), eq(versions.number, 1)));
    // As reportFrame records a frame that tried to leave (lib/artifacts/frames.ts).
    await db.update(artifactMeta).set({ sandboxFlag: "navigated", sandboxFlaggedAt: new Date(clock.t) }).where(eq(artifactMeta.versionId, v1!.id));
    await memberFrame(db, owner, brochure.pageId, { version: 1 });
    t.brochure = brochure.pageId;
    // The brochure's second version names what it was made from (0058): the doc, in the archive.
    const [doc1] = await db.select({ id: versions.id }).from(versions).where(and(eq(versions.pageId, w.doc), eq(versions.number, 1)));
    await recordSources(db, { organisationId: w.org.id, pageId: brochure.pageId, version: second.version }, [{ pageId: w.doc, versionId: doc1!.id, version: 1, title: "Working with us", spaceId: w.space.id }]);

    // A PDF made from the doc by a renderer that answers as the real one does, read clean by the extractor.
    const asked = await requestRender(db, { viewer: owner, pageId: w.doc });
    if (!asked.ok) throw new Error(asked.message);
    await runRender(db, asked.render.id, {
      store: source,
      fetchImpl: (async () =>
        new Response(new Uint8Array(makePdf(["Working with us, in print"])), {
          status: 200,
          headers: { "content-type": "application/pdf", "x-render-pages": "1", "x-render-blocked": "0", "x-renderer-build": "fake-build", "x-renderer-chromium": "Fake Chromium 1", "x-renderer-image": "codefox-library-renderer:fake" },
        })) as unknown as typeof fetch,
    });
    await extractAll(db, source, w.org.id);

    // Shares: a colleague, a link with a password, an expiry and verification, one following the latest, and their views.
    await setAllowOutsideSharing(db, owner, w.space.id, true);
    const member = await createShare(db, owner, w.doc, { kind: "member", email: colleague.email, version: 1 });
    const link = await createShare(db, owner, w.doc, { kind: "link", version: 1, expiresInDays: 30, password: "correct horse battery staple", verify: true, label: "For the board" });
    const latest = await createShare(db, owner, t.brochure, { kind: "link", version: "latest", expiresInDays: null, password: null, verify: false, label: null });
    for (const m of [member, link, latest]) if (!m.ok) throw new Error(m.message);
    t.link = tokenOf((link as { link: string }).link);
    t.latest = tokenOf((latest as { link: string }).link);
    const linkId = (link as { shareId: string }).shareId;
    await logView(db, { organisationId: w.org.id, shareId: linkId, version: 1, email: "board@apex.test", userAgent: "Mozilla/5.0 (Macintosh) Version/18.0 Safari/605.1.15" });
    // Sent another way (0073): one live record, and one withdrawn, which travels as withdrawn.
    const person = { ...owner, kind: "person" as const };
    await db.transaction((tx) => recordSentOutside(tx, person, { pageId: w.doc, version: 1, sentOn: "2026-10-09", note: "By email, from Bastian", how: "screen" }));
    const mistaken = await db.transaction((tx) => recordSentOutside(tx, person, { pageId: w.doc, version: 1, sentOn: "2026-10-08", how: "mcp" }));
    await db.transaction((tx) => withdrawSentOutside(tx, person, { pageId: w.doc, sendId: mistaken.id, how: "screen" }));
    await logView(db, { organisationId: w.org.id, shareId: (member as { shareId: string }).shareId, version: 1, viewerId: colleague.id, userAgent: "Mozilla/5.0 Chrome/130.0" });
    // A verification code asked for, and a visitor's session: neither ever leaves (the gate's step below asks for a second code).
    const [shareRow] = await db.select().from(sharesTable).where(eq(sharesTable.id, linkId));
    // (Its own address: codes are rate-limited by address, and other runs ask for the board's.)
    expect(await requestCode(db, shareRow!, `board.${randomBytes(4).toString("hex")}@apex.test`)).toMatchObject({ ok: true });
    await passStep(db, shareRow!, t.link, undefined, { email: "board@apex.test" });

    // The room: its look and logo, its join link, alerts, a published new version, a gated item with
    // its locked cut, an item removed, one from a house space (outside this export), a link revoked.
    await setRoomLook(db, owner, w.roomId, { source: "manual", accent: "#2f7a6c" });
    await setRoomLogo(db, owner, w.roomId, PNG);
    await updateRoomSettings(db, owner, w.roomId, { name: "Apex Rigging: the proposal", preparedFor: "Apex Rigging", contactEmail: "", expiresOn: "", verifyEveryVisit: false, allowedDomains: "apex.test", blockedDomains: "", selfInvite: true, retentionDays: "" });
    t.join = tokenOf(await makeJoinLink(db, owner, w.roomId));
    await setRoomAlerts(db, owner, w.roomId, { kinds: ["opened", "question"], slackChannel: "" });
    const again = await writePage({ actor: { id: owner.id, kind: "person" }, organisationId: w.org.id, pageId: w.doc, baseVersion: 1, markdown: "# Working with us\n\nTwelve weeks, one record, and a review each fortnight.\n", channel: "import", idempotencyKey: k() });
    if (!again.ok) throw new Error(again.message);
    await publishVersion(db, owner, w.items.forApex, { version: "latest" });
    await addItem(db, owner, w.roomId, { pageId: t.brochure, version: "latest", title: "The brochure", gated: true, lockedPageId: w.deckLocked, lockedVersion: "latest" });
    const gone = await addItem(db, owner, w.roomId, { pageId: w.deckLocked, version: "latest", title: "The short deck" });
    await removeItem(db, owner, gone);
    const house = await seedSpace(w.org, { kind: "team", name: "House", visibility: "org", members: [[owner.id, "manage"]] });
    const housePage = await writeDoc(w.org, house.id, owner, "Security", "# Security\n\nHow we keep your data.");
    await setRoomsMayShow(db, owner, house.id, true);
    t.house = house.id;
    t.houseItem = await addItem(db, owner, w.roomId, { pageId: housePage, version: "latest", title: "Security" });
    await revokeInvitee(db, owner, w.inviteeIds.ravi);

    // The gate: every built-in step, taken by Willem, and a source outside Library (a fake signing step).
    const terms = await writeDoc(w.org, w.space.id, owner, "Mutual confidentiality", "# Confidentiality\n\nWhat you read here stays between us.");
    await addStep(db, owner, w.roomId, "accept-terms", { pageId: terms, version: "", statement: "", askAgain: "on" });
    await addStep(db, owner, w.roomId, "verify-email", { addresses: "", domains: "apex.test" });
    await addStep(db, owner, w.roomId, "answer-questions", { questions: JSON.stringify([{ label: "What are you looking for?", type: "short", required: true }]) });
    await addStep(db, owner, w.roomId, "owner-approval", { approverId: partner.id });
    const signStep = await addStep(db, owner, w.roomId, fake.kind.kind, {}, kinds);
    const room = (await roomById(db, w.roomId))!;
    const [willem] = await db.select().from(invitees).where(eq(invitees.id, w.inviteeIds.willem));
    const taker: Taker = { room, invitee: willem!, visit: null };
    const steps = (await gateView(db, room, willem!.id, { kinds })).steps.map((s) => s.step.id);
    expect(await acceptTermsAs(db, taker, steps[0]!, { name: "Willem Steyn", agreed: true })).toEqual({ ok: true });
    // An address of this run's own: other tests' mail to Willem goes through the same lane.
    const proved = `willem.${randomBytes(4).toString("hex")}@apex.test`;
    expect(await requestGateCode(db, taker, steps[1]!, proved)).toMatchObject({ ok: true });
    await box.deliver();
    expect(await checkGateCode(db, taker, steps[1]!, proved, codeIn(box.last(proved)!.text)!)).toMatchObject({ ok: true });
    const questions = (await gateView(db, room, willem!.id, { kinds })).steps[2]!;
    const qid = (questions.config as { questions: Array<{ id: string }> }).questions[0]!.id;
    expect(await answerAs(db, taker, steps[2]!, new Map([[qid, "The pricing"]]))).toEqual({ ok: true });
    expect(await askToBeLetIn(db, taker, steps[3]!, "Joining from finance.")).toEqual({ ok: true });
    await decideApproval(db, partner, (await waitingAsks(db, room))[0]!.ask.id, "approved");
    const at = new Date(clock.t + 60_000);
    fake.truth.set("", { done: true, why: "completed" });
    expect(await applyFact(db, { step: { id: signStep, organisationId: w.org.id, roomId: w.roomId }, inviteeId: null }, { done: true, why: "completed", at }, { source: "fake-sign", id: "completed-1" })).toBe("applied");
    await box.close();

    // What Corsac's and Fennec's steps keep (their producers need a paired Corsac and Fennec, and their
    // own tests drive them: lib/integrations/corsac/sign.int.test.ts, fennec/deal-document.int.test.ts).
    await db.update(roomsTable).set({ fennecDealId: "dl_apex" }).where(eq(roomsTable.id, w.roomId));
    await db.insert(fennecRooms).values({ organisationId: w.org.id, roomId: w.roomId, dealId: "dl_apex", dealTitle: "Apex Rigging: data platform", dealUrl: "https://crm.example.test/deals/dl_apex", companyId: "cmp_apex", companyName: "Apex Rigging", accent: "#2f7a6c", logo: PNG, logoType: "image/png", logoSha256: createHash("sha256").update(PNG).digest("hex") });
    await db.insert(fennecGateDocuments).values({ organisationId: w.org.id, stepId: signStep, roomId: w.roomId, dealId: "dl_apex", kind: "nda", kindLabel: "NDA", signedStep: "nda_signed", milestoneListed: true, signatoryName: "Willem Steyn", signatoryEmail: "willem@apex.test", paperStatus: "completed" });
    await db.insert(corsacDocuments).values({
      id: newId("csd"),
      organisationId: w.org.id,
      roomId: w.roomId,
      stepId: signStep,
      signatoryInviteeId: w.inviteeIds.willem,
      signatoryName: "Willem Steyn",
      signatoryEmail: "willem@apex.test",
      status: "sent",
      corsacDocumentId: `doc_${randomBytes(8).toString("hex")}`,
      corsacRecipientId: `rcp_${randomBytes(8).toString("hex")}`,
      templateId: "tpl_nda",
      request: { title: "Mutual NDA", bindings: [{ roleName: "Signer", name: "Willem Steyn", email: "willem@apex.test" }], prefill: { company: { value: "Apex Rigging", readOnly: true } }, signersMayDelegate: true },
      createdBy: owner.id,
      sentAt: at,
    });
    await db.insert(fennecDocuments).values({ organisationId: w.org.id, documentId: `fdoc_${randomBytes(8).toString("hex")}`, pageId: w.deck, versions: 1, movedBy: owner.id });
    await db.insert(suiteFilings).values({ organisationId: w.org.id, source: "corsac", documentId: `doc_${randomBytes(8).toString("hex")}`, version: 1, pageId: w.deck });

    before = await recordsOf(db, w.org.id, (id) => id);
    cover(before);
    expect(await neverCarried(db, w.org.id)).toMatchObject({ shareCodes: 2, shareSessions: 1, frameTokens: expect.any(Number), notifications: expect.any(Number) });

    const file = await exportFile(owner, { kind: "space", spaceId: w.space.id }, source);
    fresh = await freshInstall();
    importer = await firstAdmin(fresh.db, { email: owner.email, name: owner.name ?? "Ada Lovelace" });
    t.partnerHere = newId("usr");
    await fresh.db.insert(users).values({ id: t.partnerHere, organisationId: importer.organisationId, email: t.partnerEmail!, name: "Pat Partner", role: "member" });
    const imported = await importArchive({ importer, file }, { db: fresh.db, store: target });
    if (!imported.ok) throw new Error(imported.message);
    report = imported;
  }, 180_000);

  afterAll(async () => {
    await fresh?.drop();
    removeTemp();
  });

  it("brings every record across, item by item, and names the few it cannot", async () => {
    expect(report.problems).toEqual([]);
    // The house page is in a space this export does not hold: its item, and that item's publication, stay behind.
    const housePubs = before["room-publications"]!.filter((p) => p.itemId === t.houseItem).map((p) => p.id);
    expect(report.leftOut.sort((a, b) => a.key.localeCompare(b.key))).toEqual(
      [{ record: "room-items", key: t.houseItem, why: expect.stringMatching(/its page is not here/) }, ...housePubs.map((id) => ({ record: "room-publications", key: id as string, why: expect.stringMatching(/its room item is not here/) }))].sort((a, b) => a.key.localeCompare(b.key)),
    );
    const owner = w.owner.id;
    const after = await recordsOf(fresh.db, importer.organisationId, (id) => id);
    const expected = await recordsOf(db2(), w.org.id, (id) => (id === owner ? importer.id : id === t.partner ? t.partnerHere! : id));
    // Without what was left out and the house space's own setting (that space is not in this export). The brochure's
    // image went with it: a picture is never held for not being scanned.
    const ids = new Set([t.houseItem, ...housePubs]);
    for (const [name, rows] of Object.entries(expected)) {
      expected[name] = rows
        .filter((r) => !ids.has(r.id as string) && !(name === "room-sources" && r.spaceId === t.house))
        .map((r) => Object.fromEntries(Object.entries(r).map(([c, v]) => [c, v === t.houseItem ? null : v])));
    }
    expect(report.withheld.filter((x) => x.image)).toEqual([]);
    for (const name of Object.keys(expected)) expect(after[name], name).toEqual(expected[name]);
    // A link's sealed token never travels: where it is imported the links work by their hash, and copy again only once made again.
    const sealedHere = await fresh.db.select({ sealed: invitees.tokenSealed }).from(invitees).where(eq(invitees.organisationId, importer.organisationId));
    expect(sealedHere.length).toBeGreaterThan(0);
    expect(sealedHere.every((r) => r.sealed === null)).toBe(true);
    expect(after["artifact-assets"]!.map((a) => a.path).sort()).toEqual(["logo.png", "logo.png", "style.css", "style.css"]);
    // The approver named inside a step's configuration is who they are here, as every person column is.
    expect(after["gate-steps"]!.find((g) => g.kind === "owner-approval")!.config).toMatchObject({ approverId: t.partnerHere });
    expect(after["gate-approvals"]![0]).toMatchObject({ approverId: t.partnerHere, decidedBy: t.partnerHere });
    expect(Object.values(report.records).reduce((n, r) => n + r.imported, 0)).toBe(Object.entries(after).filter(([n]) => !n.startsWith("artifact-")).reduce((n, [, r]) => n + r.length, 0));
  });

  it("never carries a verification code, a visitor's session, a frame token or anyone's inbox", async () => {
    expect(await neverCarried(fresh.db, importer.organisationId)).toEqual({ shareCodes: 0, shareSessions: 0, frameTokens: 0, notifications: 0 });
  });

  it("the links still open: share links, invitations, the join link, and a revoked one does not", async () => {
    for (const token of [t.link, t.latest]) expect((await visitLink(fresh.db, token!, undefined)).step, token).toBe((await visitLink(db2(), token!, undefined)).step);
    expect((await visitLink(fresh.db, t.latest!, undefined)).step).toBe("open");
    expect(await openVisit(fresh.db, w.tokens.zia, undefined)).toMatchObject({ invitee: { id: w.inviteeIds.zia } });
    expect(await openVisit(fresh.db, w.tokens.ravi, undefined)).toBeNull();
    expect((await visitRoom(fresh.db, t.join!, undefined)).step).toBe("join");
    // And the gate decides the same: every step Willem took is his there too.
    const ask = async (d: Db) => {
      const room = (await roomById(d, w.roomId))!;
      const [willem] = await d.select().from(invitees).where(eq(invitees.id, w.inviteeIds.willem));
      const item = (await d.select({ id: sql<string>`id` }).from(sql`room_items`).where(sql`room_id = ${w.roomId} AND gated AND removed_at IS NULL`))[0]!;
      return decide(d, { room, invitee: willem!, item }, { kinds });
    };
    expect(await ask(fresh.db)).toEqual(await ask(db2()));
    expect(await ask(fresh.db)).toEqual({ open: true });
  });

  it("is idempotent: a second import writes no record twice", async () => {
    const file = await exportFile(w.owner, { kind: "space", spaceId: w.space.id }, source);
    const again = await importArchive({ importer, file }, { db: fresh.db, store: target });
    if (!again.ok) throw new Error(again.message);
    expect(Object.values(again.records).every((r) => r.imported === 0)).toBe(true);
    expect(again.records.visits).toMatchObject({ imported: 0, existing: before.visits!.length });
  });
});

describe("phase 2's records, round trip: the old data room moved in, exported with its organisation", () => {
  const ADMIN = "fixture-admin-token-0123456789abcdef";
  const routes = JSON.parse(readFileSync(path.join(FIXTURE_DIR, "routes.json"), "utf8")) as { tokens: Record<string, string> };
  const source = blobStore();
  const target = freshStore();
  let fresh: FreshInstall;
  let importer: Viewer & { email: string };
  let report: ArchiveImportReport;
  let owner: Viewer & { email: string };
  let orgId: string;

  beforeAll(async () => {
    const db = getDb();
    const sqlite = path.join(tempDir(), "data-room.sqlite");
    const d = new DatabaseSync(sqlite);
    d.exec(readFileSync(path.join(FIXTURE_DIR, "data-room.sql"), "utf8"));
    d.close();
    const map = await readDataRoomMap(MAP_PATH);
    // The fixture's links are the same every run: another run's (or the data room test's) go first.
    await db.delete(invitees).where(inArray(invitees.tokenHash, Object.values(routes.tokens).map(tokenHash)));
    const w = await seedDataRoomWorld(map);
    owner = w.owner;
    orgId = w.org.id;
    const moved = await importDataRoom(db, { importer: w.owner, map, old: readOldDatabase(sqlite), rooms: w.rooms, adminToken: ADMIN, dryRun: false });
    expect(moved.problems).toEqual([]);
    // The organisation's own: its brand, a preset, and a space whose pages rooms may show.
    await setBrand(db, owner, { name: "Codefox", accent: "#2f7a6c", paper: "Letter" });
    await setBrandLogo(db, owner, PNG);
    await setPreset(db, owner, "deal", { name: "Deal room", description: "For a deal in Fennec.", verifyEveryVisit: false, downloads: true, watermark: true, print: false, expiryDays: 90, retentionDays: 365 });
    const house = await seedSpace(w.org, { kind: "team", name: "House", visibility: "org", members: [[owner.id, "manage"]] });
    await setRoomsMayShow(db, owner, house.id, true);

    const file = await exportFile(owner, { kind: "organisation" }, source);
    fresh = await freshInstall();
    importer = await firstAdmin(fresh.db, { email: owner.email, name: "Ada Founder" });
    const imported = await importArchive({ importer, file }, { db: fresh.db, store: target });
    if (!imported.ok) throw new Error(imported.message);
    report = imported;
  }, 180_000);

  afterAll(async () => {
    await fresh?.drop();
    removeTemp();
  });

  it("brings every record across, item by item, the import's ledger and the brand included", async () => {
    expect(report.problems).toEqual([]);
    expect(report.leftOut).toEqual([]);
    const before = await recordsOf(getDb(), orgId, (id) => (id === owner.id ? importer.id : id));
    cover(before);
    const after = await recordsOf(fresh.db, importer.organisationId, (id) => id);
    for (const name of Object.keys(before)) expect(after[name], name).toEqual(before[name]);
    expect(after.brand).toEqual([expect.objectContaining({ name: "Codefox", paper: "Letter", logo: PNG })]);
    expect(after["data-room-ledger"]!.length).toBeGreaterThan(100);
  });

  it("the old links still open there, and the old admin page still leads to the rooms", async () => {
    expect(await isOldAdminToken(fresh.db, ADMIN)).toBe(true);
    expect(await openVisit(fresh.db, routes.tokens.willem!, undefined)).not.toBeNull();
    expect(await openVisit(fresh.db, routes.tokens.zia!, undefined)).toBeNull();
  });
});

describe("an archive made before phase 2's records (library-export.v1)", () => {
  it("still imports, whole", async () => {
    const fresh = await freshInstall();
    try {
      const importer = await firstAdmin(fresh.db);
      const ids = { person: newId("usr"), space: newId("spc"), page: newId("pge"), version: newId("ver") };
      const now = new Date().toISOString();
      const file = path.join(tempDir(), "v1.tar.gz");
      const { createGzip } = await import("node:zlib");
      const gzip = createGzip();
      const done = pipeline(gzip, createWriteStream(file));
      const tar = new TarWriter(gzip);
      const lines: string[] = [];
      const put = async (name: string, data: string) => lines.push(JSON.stringify({ entry: name, ...(await tar.add(name, data)) }));
      const json = (v: unknown) => `${JSON.stringify(v, null, 1)}\n`;
      await put("format.json", json({ format: "library-export.v1", exportedAt: now, scope: { kind: "organisation" }, organisation: { id: "org_old", name: "Old", domain: "old.test" }, exportedBy: ids.person, notYet: ["comments", "proposals", "shares", "rooms"] }));
      await put("people.json", json([{ id: ids.person, email: "writer@old.test", name: "Old Writer", kind: "person", role: "member", ownerUserId: null, deactivated: false }]));
      await put(`spaces/${ids.space}.json`, json({ id: ids.space, kind: "team", slug: "old-handbook", name: "Old handbook", visibility: "org", ownerId: null, createdBy: ids.person, createdChannel: "editor", aiWritesDirectly: false, fennecCompanyId: null, createdAt: now, members: [{ userId: ids.person, right: "manage", createdAt: now }] }));
      await put(`pages/${ids.page}/page.json`, json({ id: ids.page, spaceId: ids.space, parentId: null, sortKey: "a0", kind: "doc", title: "Welcome", aliases: [], createdAt: now, trashedAt: null, importKey: null, clientMeta: null, images: [] }));
      await put(`pages/${ids.page}/versions/1.json`, json({ id: ids.version, pageId: ids.page, number: 1, authorIds: [ids.person], channel: "import", mcpSessionId: null, note: null, name: null, createdAt: now, sourceCommit: null, content: "markdown", blobHash: null, fileName: null, purgedAt: null, refs: [], withheld: null }));
      await put(`pages/${ids.page}/versions/1.md`, "# Welcome\n\nFrom before phase 2.\n");
      await put("links.ndjson", "");
      const header = { format: "library-export.v1", entries: lines.length, withheld: 0, counts: { spaces: 1, pages: 1, versions: 1, blobs: 0, links: 0 } };
      await tar.add("manifest.ndjson", [JSON.stringify(header), ...lines].join("\n") + "\n");
      await tar.finish();
      await done;
      const r = await importArchive({ importer, file }, { db: fresh.db, store: freshStore() });
      expect(r).toMatchObject({ ok: true, format: { format: "library-export.v1" }, pages: { imported: 1 }, versions: { imported: 1 }, records: {}, leftOut: [], problems: [] });
      const [v] = await fresh.db.select({ markdown: versions.markdown }).from(versions).where(eq(versions.id, ids.version));
      expect(v!.markdown).toBe("# Welcome\n\nFrom before phase 2.\n");
    } finally {
      await fresh.drop();
      removeTemp();
    }
  });
});


// ---------------------------------------------------------------------------------------------------
// Phase 3's records (library-export.v3).

/** The inbox, the digests sent and who was told of a mention in a page's text: never in an archive. */
async function neverLeaves(d: Db, org: string): Promise<{ inbox: number; digests: number; ledger: number }> {
  const [row] = (await d.execute(sql`SELECT (SELECT count(*) FROM notifications WHERE organisation_id = ${org})::int AS inbox,
    (SELECT count(*) FROM digests WHERE organisation_id = ${org})::int AS digests, (SELECT count(*) FROM text_mentions WHERE organisation_id = ${org})::int AS ledger`)) as unknown as Array<{ inbox: number; digests: number; ledger: number }>;
  return { ...row! };
}

const ok = <T extends { ok: boolean }>(r: T): Extract<T, { ok: true }> => {
  if (!r.ok) throw new Error(JSON.stringify(r));
  return r as Extract<T, { ok: true }>;
};

describe("phase 3's records, round trip: a team working together, exported with its organisation", () => {
  const KEY = "AKIAIOSFODNN7EXAMPLE";
  const source = freshStore();
  const target = freshStore();
  let fresh: FreshInstall;
  let importer: Viewer & { email: string };
  let report: ArchiveImportReport;
  let w: Setting;
  let raw: string;
  let before: Rows;
  const t: Record<string, string> = {};

  beforeAll(async () => {
    const d = getDb();
    // Cal manages the space and is the organisation's admin; Eve edits, Bea reads, and an agent edits.
    w = await setting();
    const org = w.org.id;
    await d.update(users).set({ role: "admin" }).where(eq(users.id, w.cal.id));
    const cal = { ...w.cal, role: "admin" as const };
    const eve = { ...w.eve, role: "member" as const };
    const bea = { ...w.bea, role: "member" as const };
    const at = (actor: { id: string; kind: "person" | "agent" }) => ({ actor: { id: actor.id, kind: actor.kind }, organisationId: org });

    // The space's settings, every one away from its default.
    await setSpaceCollaboration(d, cal, w.spaceId, { reviewAsks: "editors", commentsFrom: "readers", suggestionsFrom: "readers" });
    await setOfferOrganisationTemplates(d, cal, w.spaceId, false);
    await setAllowOutsideSharing(d, cal, w.spaceId, true);
    await setGraphColour(d, cal, w.spaceId, 2);
    await setAiWritesDirectly(d, cal, w.spaceId, true);

    // Eve's live session names Bea in the text: a version on channel `editor`, as a session's cut is.
    const named = doc("# Q4 pricing plan", `Price: 10 per seat, as [@Bea Reader](mailto:${w.bea.email}) asked.`, "Scope: two sites.", "Support: email only.", "Onboarding: one call.", "Terms: net 30.");
    await withPageLock(d, w.pageId, (tx) => insertVersion(tx, { organisationId: org, pageId: w.pageId, markdown: named, authorIds: [w.eve.id], channel: "editor" }));

    // Comments: on a passage (mentioning Eve, answered, resolved, its live positions set as a session sets them),
    // on the page (a reply holding a key, a reply deleted), and on a PDF's page.
    const onScope = ok(await addComment({ ...at(w.bea), pageId: w.pageId, body: `Two sites, [@Eve Editor](mailto:${w.eve.email})?`, anchor: { kind: "text", quote: "Scope: two sites." }, idempotencyKey: k() }));
    ok(await reply({ ...at(w.eve), threadId: onScope.threadId, body: "Yes, two.", idempotencyKey: k() }));
    ok(await setResolved({ ...at(w.cal), threadId: onScope.threadId, resolved: true }));
    await d.update(commentThreads).set({ anchorStart: "AQID", anchorEnd: "BAUG", anchorEpoch: 0 }).where(eq(commentThreads.id, onScope.threadId));
    const onPage = ok(await addComment({ ...at(w.eve), pageId: w.pageId, body: "Is this ready to send?", anchor: { kind: "page" }, idempotencyKey: k() }));
    t.leaked = ok(await reply({ ...at(w.eve), threadId: onPage.threadId, body: `It needs ${KEY} to deploy.`, idempotencyKey: k() })).commentId;
    const gone = ok(await reply({ ...at(w.bea), threadId: onPage.threadId, body: "Wrong thread, sorry.", idempotencyKey: k() }));
    ok(await deleteComment({ ...at(w.bea), commentId: gone.commentId }));
    const pdf = await uploadFilePage({ actor: { ...cal, kind: "person" }, spaceId: w.spaceId, fileName: "Terms.pdf", body: chunks(makePdf(["Terms page one", "Terms page two"])) }, { store: source });
    if (!pdf.ok) throw new Error(pdf.message);
    await extractAll(d, source, org);
    ok(await addComment({ ...at(w.eve), pageId: pdf.pageId, body: "Page two needs a signature line.", anchor: { kind: "pdf-page", version: 1, pdfPage: 2 }, idempotencyKey: k() }));

    // A page holding a key, its version flagged: a thread quoting it, and a suggestion taking it out, whose base side holds it.
    t.keys = (await createPage(d, cal, { spaceId: w.spaceId, title: "Keys" })).id;
    // A page made on screen starts with an empty first version.
    ok(await writePage({ ...at(w.cal), pageId: t.keys, baseVersion: 1, markdown: doc("# Keys", `The deploy key is ${KEY}, for now.`, "Rotate it monthly."), channel: "import", idempotencyKey: k() }));
    t.onKey = ok(await addComment({ ...at(w.eve), pageId: t.keys, body: "Should this be here?", anchor: { kind: "text", quote: `The deploy key is ${KEY}, for now.` }, idempotencyKey: k() })).threadId;
    t.removal = ok(await proposeEdit({ ...at(w.eve), pageId: t.keys, baseVersion: 2, markdown: doc("# Keys", "The deploy key is in the vault.", "Rotate it monthly."), idempotencyKey: k() })).proposalId;

    // An AI session: it suggests three changes (one discussed in a review thread), two are accepted; it
    // writes a page directly, which Cal reverts. And an idle run, as the gateway's calls make one.
    t.session = `mcs_${newId("usr").slice(4)}`;
    await recordNamedSession(d, t.session, { organisationId: org, userId: w.eve.id, keyRef: "key_roundtrip", client: "Claude" });
    const three = named.replace("10 per seat", "12 per seat").replace("email only", "email and phone").replace("net 30", "net 45");
    const byAi = ok(await propose(w, w.eve, three, { mcpSessionId: t.session }));
    t.proposal = byAi.proposalId;
    const review = ok(await startReviewThread({ ...at(w.cal), proposalId: byAi.proposalId, change: 2, body: "Why phone as well?", idempotencyKey: k() }));
    ok(await reply({ ...at(w.agent), threadId: review.threadId, body: "The client asked for it.", idempotencyKey: k() }));
    ok(await decideChanges(w, w.cal, byAi.proposalId, [[1, "accept"], [2, "reject"], [3, "accept"]]));
    // Bea's draft in suggest mode, and a suggestion holding a key, with a thread on it.
    ok(await suggest(w, w.bea, three.replace("one call", "two calls").replace("10 per seat", "12 per seat")));
    t.flagged = ok(await propose(w, w.agent, three.replace("two sites", `two sites, deployed with ${KEY}`))).proposalId;
    ok(await startReviewThread({ ...at(w.cal), proposalId: t.flagged, change: null, body: "Take the key out first.", idempotencyKey: k() }));
    const notes = (await createPage(d, cal, { spaceId: w.spaceId, title: "Session notes" })).id;
    ok(await writePage({ ...at(w.cal), pageId: notes, baseVersion: 1, markdown: doc("# Session notes", "Before Claude."), channel: "import", idempotencyKey: k() }));
    ok(await writePage({ ...at(w.eve), pageId: notes, baseVersion: 2, markdown: doc("# Session notes", "Claude was here."), channel: "mcp", mcpSessionId: t.session, idempotencyKey: k() }));
    ok(await revertSession({ ...cal, kind: "person" }, { sessionId: t.session, idempotencyKey: k() }));
    await currentRun(d, { organisationId: org, userId: w.eve.id, keyRef: "foxden_gateway", client: "foxden" }, 30 * 60_000);

    // Templates: one for the space, one for the organisation.
    for (const [title, scope] of [["Meeting notes", "space"], ["Client brief", "organisation"]] as const) {
      const page = (await createPage(d, cal, { spaceId: w.spaceId, title })).id;
      ok(await writePage({ ...at(w.cal), pageId: page, baseVersion: 1, markdown: doc(`# ${title}`, "Who, what, next."), channel: "import", idempotencyKey: k() }));
      await setTemplateScope(d, cal, page, scope);
    }

    // The notice lane as it runs: Bea told of her mention, authors set watching, the inbox and the ledger filled.
    await runNoticeLane({ pageIds: [w.pageId, t.keys, notes, pdf.pageId] });
    // Watching by choice, and each person's settings: Dot's address is someone's in another organisation where it lands.
    await setPageWatch(d, eve, w.pageId, "branch");
    await setPageWatch(d, bea, w.pageId, "stopped");
    await setSpaceWatch(d, cal, w.spaceId, true);
    const dot = await seedPerson(w.org, { name: "Dot Elsewhere" });
    await setMemberRight(d, cal, w.spaceId, dot.id, "read");
    t.dot = dot.id;
    t.dotEmail = dot.email;
    await setPageWatch(d, dot, w.pageId, "page");
    await setNoticeSettings(d, dot, { digest: "off" });
    await setNoticeSettings(d, bea, { digest: "weekdays", digestHour: 9, timeZone: "Europe/London", watchOwn: false, aiMentions: "digest" });
    await setTopicChoices(d, bea, "reply", { inbox: false, email: "off" });
    await setOrganisationDefaults(d, cal, { digestHour: 7, timeZone: "Europe/Paris", choices: { watch: { inbox: true, email: "off" } } });
    await d.insert(digests).values({ organisationId: org, userId: w.bea.id, localDate: "2026-11-02", entries: 2, state: "sent", sentAt: new Date() });

    before = await recordsOf(d, org, (id) => id);
    cover(before);
    // What never leaves is there to leave: the inbox, a digest sent and the text mention ledger.
    expect(await neverLeaves(d, org)).toEqual({ inbox: expect.any(Number), digests: 1, ledger: 1 });
    expect((await neverLeaves(d, org)).inbox).toBeGreaterThan(0);

    const file = await exportFile(cal, { kind: "organisation" }, source);
    raw = gunzipSync(readFileSync(file)).toString("latin1");
    fresh = await freshInstall();
    importer = await firstAdmin(fresh.db, { email: w.cal.email, name: "Cal Manager" });
    // Dot's address is already someone's in another organisation on the install it lands in.
    const elsewhere = await firstAdmin(fresh.db);
    await fresh.db.insert(users).values({ id: newId("usr"), organisationId: elsewhere.organisationId, email: t.dotEmail!, name: "Dot", role: "member" });
    const imported = await importArchive({ importer, file }, { db: fresh.db, store: target });
    if (!imported.ok) throw new Error(imported.message);
    report = imported;
  }, 240_000);

  afterAll(async () => {
    await clearNotices();
    await fresh?.drop();
    removeTemp();
  });

  it("is the current format, and says it holds people's notification settings and watches", () => {
    expect(report.format).toMatchObject({ format: FORMAT, notes: expect.arrayContaining([expect.stringMatching(/notification settings: what they watch/)]) });
    expect(FORMAT).toBe("library-export.v5");
  });

  it("brings every phase 3 record across, item by item, and names the few it cannot", async () => {
    expect(report.problems).toEqual([]);
    // Dot's own rows: never handed to someone else.
    expect(report.leftOut.map((l) => l.record).sort()).toEqual(["notice-settings", "watches"]);
    expect(report.leftOut.every((l) => /not here as themselves/.test(l.why))).toBe(true);
    const cal = w.cal.id;
    const after = await recordsOf(fresh.db, importer.organisationId, (id) => id);
    const expected = await recordsOf(getDb(), w.org.id, (id) => (id === cal ? importer.id : id));
    const proposalsHeld = new Set([t.flagged!, t.removal!]);
    const threadsHeld = new Set([t.onKey!, ...expected["proposal-threads"]!.filter((r) => proposalsHeld.has(r.proposalId as string)).map((r) => r.threadId as string)]);
    const commentsHeld = new Set([t.leaked!, ...expected.comments!.filter((c) => threadsHeld.has(c.threadId as string)).map((c) => c.id as string)]);
    const keep: Record<string, (r: Record<string, unknown>) => boolean> = {
      "comment-threads": (r) => !threadsHeld.has(r.id as string),
      comments: (r) => !commentsHeld.has(r.id as string),
      "comment-mentions": (r) => !commentsHeld.has(r.commentId as string),
      proposals: (r) => !proposalsHeld.has(r.id as string),
      "proposal-changes": (r) => !proposalsHeld.has(r.proposalId as string),
      "proposal-threads": (r) => !proposalsHeld.has(r.proposalId as string),
      watches: (r) => r.userId !== t.dot,
      "notice-settings": (r) => r.userId !== t.dot,
    };
    for (const [name, filter] of Object.entries(keep)) expected[name] = expected[name]!.filter(filter);
    // A thread's live positions name the live doc's Yjs items, which no archive carries: its quote finds it again.
    expected["comment-threads"] = expected["comment-threads"]!.map((r) => ({ ...r, anchorStart: null, anchorEnd: null, anchorEpoch: null }));
    for (const name of Object.keys(expected)) expect(after[name], name).toEqual(expected[name]);
    // Every phase 3 record has rows here: none was left unexercised.
    for (const name of ["comment-threads", "comments", "comment-mentions", "proposals", "proposal-changes", "proposal-threads", "watches", "space-watches", "ai-sessions", "session-reverts", "session-revert-pages", "notice-settings", "notification-choices", "notice-defaults", "notice-default-choices"])
      expect(after[name]!.length, name).toBeGreaterThan(0);
    expect(new Set(after["comment-threads"]!.map((r) => r.anchorKind))).toEqual(new Set(["text", "page", "pdf-page", "proposal"]));
  });

  it("keeps each space's settings and each page's template mark", async () => {
    const spaceOf = async (d: Db, org: string) => {
      const keyOf = new Map((await d.select({ id: spaceTypes.id, key: spaceTypes.key }).from(spaceTypes).where(eq(spaceTypes.organisationId, org))).map((t) => [t.id, t.key]));
      return (await d.select().from(spaces).where(eq(spaces.organisationId, org))).map(({ organisationId: _, createdBy: __, typeId, ...s }) => ({ ...s, type: typeId && keyOf.get(typeId) }));
    };
    expect(await spaceOf(fresh.db, importer.organisationId)).toEqual(await spaceOf(getDb(), w.org.id));
    expect((await spaceOf(fresh.db, importer.organisationId))[0]).toMatchObject({ reviewAsks: "editors", offerOrganisationTemplates: false, allowOutsideSharing: true, graphColour: 2, aiWritesDirectly: true });
    const marks = async (d: Db, org: string) => (await d.select({ id: pages.id, templateScope: pages.templateScope }).from(pages).where(eq(pages.organisationId, org))).sort((a, b) => a.id.localeCompare(b.id));
    expect(await marks(fresh.db, importer.organisationId)).toEqual(await marks(getDb(), w.org.id));
    expect((await marks(fresh.db, importer.organisationId)).map((m) => m.templateScope).filter(Boolean).sort()).toEqual(["organisation", "space"]);
  });

  it("withholds a flagged comment, a thread quoting a key and a suggestion holding one, lists each, and the key is nowhere", () => {
    expect(raw).not.toContain(KEY);
    const together = report.withheld.filter((x) => x.comment || x.thread || x.proposal);
    expect(together.map((x) => ({ comment: x.comment, thread: x.thread, proposal: x.proposal, reason: x.reason })).sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b)))).toEqual(
      [
        { comment: t.leaked, thread: undefined, proposal: undefined, reason: "credential-flagged" },
        { comment: undefined, thread: t.onKey, proposal: undefined, reason: "credential-flagged" },
        { comment: undefined, thread: undefined, proposal: t.flagged, reason: "credential-flagged" },
        { comment: undefined, thread: undefined, proposal: t.removal, reason: "credential-flagged" },
      ].sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b))),
    );
  });

  it("tells nobody anything: no event waits for the notice lane, and no inbox, digest, ledger or watch comes of it", async () => {
    const waiting = await fresh.db.select({ kind: jobOutbox.kind }).from(jobOutbox).where(and(inArray(jobOutbox.kind, [...CONSUMED_EVENTS]), inArray(jobOutbox.status, ["pending", "running", "failed"])));
    expect(waiting).toEqual([]);
    expect(await neverLeaves(fresh.db, importer.organisationId)).toEqual({ inbox: 0, digests: 0, ledger: 0 });
  });

  it("and once imported, a version that adds a mention tells only the person newly mentioned", async () => {
    const [latest] = await fresh.db.select({ number: versions.number, markdown: versions.markdown }).from(versions).where(eq(versions.pageId, w.pageId)).orderBy(sql`${versions.number} DESC`).limit(1);
    const markdown = latest!.markdown!.replace("Scope: two sites.", `Scope: two sites, [@Cal Manager](mailto:${w.cal.email}) to confirm.`);
    const made = await withPageLock(fresh.db, w.pageId, (tx) => insertVersion(tx, { organisationId: importer.organisationId, pageId: w.pageId, markdown, authorIds: [w.eve.id], channel: "editor" }));
    const [job] = await fresh.db.select().from(jobOutbox).where(and(eq(jobOutbox.kind, "library.version.created"), sql`${jobOutbox.payload}->>'versionId' = ${made.id}`));
    await versionCreated(job!.payload, { db: fresh.db, job: job as never, lastAttempt: false });
    // Bea was mentioned before the archive was made and is not told again; Cal (the importer here) is.
    expect((await fresh.db.select({ userId: textMentions.userId, outcome: textMentions.outcome }).from(textMentions).where(eq(textMentions.versionId, made.id)))).toEqual([{ userId: importer.id, outcome: "told" }]);
  });

  it("is idempotent: a second import writes no record twice", async () => {
    const file = await exportFile({ ...w.cal, role: "admin" }, { kind: "organisation" }, source);
    const again = await importArchive({ importer, file }, { db: fresh.db, store: target });
    if (!again.ok) throw new Error(again.message);
    expect(Object.values(again.records).every((r) => r.imported === 0)).toBe(true);
    expect(again.records.comments).toMatchObject({ imported: 0, existing: expect.any(Number) });
  });
});

describe("an archive made before 0034, two versions of a page under one name (library-export.v2)", () => {
  /** A hand-made archive of one page in one space, as an older Vulpes wrote it. */
  async function handMade(format: string, versionsOf: Array<{ number: number; name: string | null; purged?: boolean }>, extra: Array<[string, string]> = []) {
    const ids = { person: newId("usr"), space: newId("spc"), page: newId("pge") };
    const now = new Date().toISOString();
    const file = path.join(tempDir(), `${format}.tar.gz`);
    const { createGzip } = await import("node:zlib");
    const gzip = createGzip();
    const done = pipeline(gzip, createWriteStream(file));
    const tar = new TarWriter(gzip);
    const lines: string[] = [];
    const put = async (name: string, data: string) => lines.push(JSON.stringify({ entry: name, ...(await tar.add(name, data)) }));
    const json = (v: unknown) => `${JSON.stringify(v, null, 1)}\n`;
    await put("format.json", json({ format, exportedAt: now, scope: { kind: "organisation" }, organisation: { id: "org_old", name: "Old", domain: "old.test" }, exportedBy: ids.person, notes: [] }));
    await put("people.json", json([{ id: ids.person, email: `writer.${ids.person.slice(4, 10).toLowerCase()}@old.test`, name: "Old Writer", kind: "person", role: "member", ownerUserId: null, deactivated: false }]));
    await put(`spaces/${ids.space}.json`, json({ id: ids.space, kind: "team", slug: `old-${ids.space.slice(4, 10).toLowerCase()}`, name: "Old handbook", visibility: "org", ownerId: null, createdBy: ids.person, createdChannel: "editor", aiWritesDirectly: false, fennecCompanyId: null, createdAt: now, members: [{ userId: ids.person, right: "manage", createdAt: now }] }));
    await put(`pages/${ids.page}/page.json`, json({ id: ids.page, spaceId: ids.space, parentId: null, sortKey: "a0", kind: "doc", title: "Welcome", aliases: [], createdAt: now, trashedAt: null, importKey: null, clientMeta: null, images: [] }));
    for (const v of versionsOf) {
      await put(`pages/${ids.page}/versions/${v.number}.json`, json({ id: newId("ver"), pageId: ids.page, number: v.number, authorIds: [ids.person], channel: "import", mcpSessionId: null, note: null, name: v.name, createdAt: now, sourceCommit: null, content: v.purged ? "purged" : "markdown", blobHash: null, fileName: null, purgedAt: v.purged ? now : null, refs: [], withheld: null }));
      if (!v.purged) await put(`pages/${ids.page}/versions/${v.number}.md`, `# Welcome\n\nVersion ${v.number}.\n`);
    }
    for (const [name, data] of extra) await put(name, data);
    await put("links.ndjson", "");
    const header = { format, entries: lines.length, withheld: 0, counts: { spaces: 1, pages: 1, versions: versionsOf.length, blobs: 0, links: 0, records: {} } };
    await tar.add("manifest.ndjson", [JSON.stringify(header), ...lines].join("\n") + "\n");
    await tar.finish();
    await done;
    return { file, ...ids };
  }

  it("imports whole, named as 0034 names them: the newest keeps it, each older one takes the next free number", async () => {
    const fresh = await freshInstall();
    try {
      const importer = await firstAdmin(fresh.db);
      const made = await handMade("library-export.v2", [
        { number: 1, name: "Draft", purged: true },
        { number: 2, name: "draft" },
        { number: 3, name: "Final" },
        { number: 4, name: "DRAFT" },
        { number: 5, name: "Draft (2)" },
      ]);
      const r = await importArchive({ importer, file: made.file }, { db: fresh.db, store: freshStore() });
      expect(r).toMatchObject({ ok: true, format: { format: "library-export.v2" }, pages: { imported: 1 }, versions: { imported: 4, purged: 1 }, problems: [] });
      const names = await fresh.db.select({ number: versions.number, name: versions.name }).from(versions).where(eq(versions.pageId, made.page)).orderBy(versions.number);
      expect(names).toEqual([
        { number: 1, name: "Draft (4)" },
        { number: 2, name: "draft (3)" },
        { number: 3, name: "Final" },
        { number: 4, name: "DRAFT" },
        { number: 5, name: "Draft (2)" },
      ]);
      expect((r as ArchiveImportReport).renamed).toEqual([
        { pageId: made.page, version: 1, from: "Draft", to: "Draft (4)" },
        { pageId: made.page, version: 2, from: "draft", to: "draft (3)" },
      ]);
    } finally {
      await fresh.drop();
      removeTemp();
    }
  });

  it("imports a v3 archive whole, each space read by Ask as every space was before 0039", async () => {
    const fresh = await freshInstall();
    try {
      const importer = await firstAdmin(fresh.db);
      const made = await handMade("library-export.v3", [{ number: 1, name: null }]);
      const r = await importArchive({ importer, file: made.file }, { db: fresh.db, store: freshStore() });
      expect(r).toMatchObject({ ok: true, format: { format: "library-export.v3" }, pages: { imported: 1 }, problems: [] });
      const [space] = await fresh.db.select({ askReads: spaces.askReads }).from(spaces).where(eq(spaces.id, made.space));
      expect(space).toEqual({ askReads: true });
    } finally {
      await fresh.drop();
      removeTemp();
    }
  });

  it("refuses a v3 archive that holds phase 4's records", async () => {
    const fresh = await freshInstall();
    try {
      const importer = await firstAdmin(fresh.db);
      const made = await handMade("library-export.v3", [{ number: 1, name: null }], [["records/suite-settings.ndjson", ""]]);
      expect(await importArchive({ importer, file: made.file }, { db: fresh.db, store: freshStore() })).toMatchObject({ ok: false, reason: "invalid", message: expect.stringMatching(/library-export\.v3 archive holds no suite-settings records/) });
    } finally {
      await fresh.drop();
      removeTemp();
    }
  });

  it("refuses a v2 archive that holds phase 3's records: it is not what it says it is", async () => {
    const fresh = await freshInstall();
    try {
      const importer = await firstAdmin(fresh.db);
      const made = await handMade("library-export.v2", [{ number: 1, name: null }], [["records/comments.ndjson", ""]]);
      expect(await importArchive({ importer, file: made.file }, { db: fresh.db, store: freshStore() })).toMatchObject({ ok: false, reason: "invalid", message: expect.stringMatching(/library-export\.v2 archive holds no comments records/) });
    } finally {
      await fresh.drop();
      removeTemp();
    }
  });
});

describe("phase 4's records, round trip: Ask, the suite and a room's references, exported with its organisation", () => {
  const source = freshStore();
  const target = freshStore();
  const DEAL = "dl_0kzq3v9a1apexrigging";
  const MEETING = "m_0a1b2c3d4e5f";
  const NDA = "doc_Q2n8xK4pL7aB9cD1";
  const PIN = "c".repeat(64);
  let fresh: FreshInstall;
  let importer: Viewer & { email: string };
  let report: ArchiveImportReport;
  let raw: string;
  let spaceRaw: string;
  let orgId: string;
  let adaId: string;
  const t: Record<string, string> = {};

  beforeAll(async () => {
    const d = getDb();
    const org = await seedOrg();
    orgId = org.id;
    const ada = await seedPerson(org, { role: "admin", name: "Ada Admin" });
    adaId = ada.id;
    const bea = await seedPerson(org, { name: "Bea Reader" });
    const team = await createSpace(d, ada, { name: "Handbook", kind: "team", visibility: "org" });
    const client = await createSpace(d, ada, { name: "Apex Rigging", kind: "client", visibility: "org" });
    await setMemberRight(d, ada, team.id, bea.id, "read");
    t.team = team.id;
    t.client = client.id;

    // A page linking a record of each product by id, and a name typed by hand that names no record.
    const account = (await createPage(d, ada, { spaceId: team.id, title: "Apex account" })).id;
    t.account = account;
    const markdown = [
      "# Apex account",
      "",
      `The [[fennec:deal/${DEAL}|renewal]] comes first, as said in [[arctic:meeting/${MEETING}|our call]], and the [[corsac:document/${NDA}|NDA]] is signed.`,
      "",
      "Not yet chosen: [[fennec:Apex Rigging]]. The refund policy gives customers thirty days.",
      "",
    ].join("\n");
    ok(await writePage({ actor: { id: ada.id, kind: "person" }, organisationId: org.id, pageId: account, baseVersion: 1, markdown, channel: "import", idempotencyKey: k() }));

    // An answer asked and saved from Ask (its log row is written as it is asked), then Ask switched off.
    const gw = fakeGateway();
    const asked = await ask(d, ada, { question: "What does the refund policy give customers?" }, { env: gw.env({ LIBRARY_ASK_PER_MINUTE: "100" }), fetchImpl: gw.fetchImpl });
    if (asked.type !== "answer") throw new Error(`expected an answer, got ${asked.type}`);
    t.answer = asked.answerId;
    const saved = await saveAnswer(ada, { answerId: asked.answerId, question: "What does the refund policy give customers?", claims: asked.claims.map((c) => ({ text: c.text, citations: c.citations.map((x) => ({ versionId: x.versionId, quote: x.quote })) })) });
    if (!saved.ok) throw new Error(saved.message);
    t.saved = saved.pageId;
    t.personal = await ensurePersonalSpace(d, ada);

    // The switches: Ask off, two products' links on and Arctic's switched on and off again (a row saying off), a space Ask may not read.
    await setAskOn(d, ada, false);
    await setSuiteLinks(d, ada, "fennec", true);
    await setSuiteLinks(d, ada, "corsac", true);
    await setSuiteLinks(d, ada, "recall", true);
    await setSuiteLinks(d, ada, "recall", false);
    await setAskReads(d, ada, client.id, false);

    // A room in the client space showing a Corsac signed document by reference (written here directly, as the
    // references' own tests do: adding one asks a source), a visit that was shown it, and a refusal its owner sees.
    const roomId = await asBefore0096(await createRoom(d, ada, { spaceId: client.id, preset: "deal", name: "Apex Rigging: the NDA", preparedFor: null }), d);
    await invite(d, ada, roomId, { name: "Willem", email: "willem@apex.test", send: false });
    const [willem] = await d.select({ id: invitees.id }).from(invitees).where(eq(invitees.roomId, roomId));
    t.item = newId("rit");
    await d.insert(roomItems).values({ id: t.item, organisationId: org.id, roomId, position: 1, pageId: null, refApp: "corsac", refType: "signed-document", refId: NDA, refSha256: PIN, refTitle: "Apex mutual NDA", title: "The signed NDA", slug: "the-signed-nda", addedBy: ada.id });
    const visitId = newId("vis");
    const at = new Date();
    await d.insert(visitsTable).values({ id: visitId, organisationId: org.id, roomId, inviteeId: willem!.id, startedAt: at, lastBeatAt: at, lastCountedAt: at, browser: "Firefox" });
    await d.insert(visitItems).values({ organisationId: org.id, visitId, itemKey: t.item, itemId: t.item, sha256: PIN, seconds: 40, firstAt: at, lastAt: at });
    await d.insert(roomEvents).values({ id: newId("rev"), organisationId: org.id, roomId, inviteeId: willem!.id, itemId: t.item, visitId, kind: "reference.refused", data: { code: "not_recipient" } });

    cover(await recordsOf(d, org.id, (id) => id));
    const file = await exportFile(ada, { kind: "organisation" }, source);
    raw = gunzipSync(readFileSync(file)).toString("latin1");
    spaceRaw = gunzipSync(readFileSync(await exportFile(ada, { kind: "space", spaceId: team.id }, source))).toString("latin1");
    fresh = await freshInstall();
    importer = await firstAdmin(fresh.db, { email: ada.email, name: "Ada Admin" });
    const imported = await importArchive({ importer, file }, { db: fresh.db, store: target });
    if (!imported.ok) throw new Error(imported.message);
    report = imported;
  }, 240_000);

  afterAll(async () => {
    await fresh?.drop();
    removeTemp();
  });

  it("is the current format (v5 since space types), and says a reference opens only where the same product answers for it, and that Ask's log is not in it", () => {
    expect(report.format.format).toBe("library-export.v5");
    const notes = report.format.notes!.join("\n");
    expect(notes).toMatch(/by reference/);
    expect(notes).toMatch(/opens only in an install paired with the same Fennec or Corsac/);
    expect(notes).toMatch(/Ask's log \(who asked, when, and which versions went to the AI and were cited\) is never in it/);
    expect(report.problems).toEqual([]);
    expect(report.leftOut).toEqual([]);
  });

  it("brings every record across, item by item: the switches, the reference with its hash, and the visit with the hash it was shown", async () => {
    const after = await recordsOf(fresh.db, importer.organisationId, (id) => id);
    const expected = await recordsOf(getDb(), orgId, (id) => (id === adaId ? importer.id : id));
    for (const name of Object.keys(expected)) expect(after[name], name).toEqual(expected[name]);
    expect(after["ask-settings"]).toEqual([expect.objectContaining({ askOn: false, updatedBy: importer.id })]);
    expect(after["suite-settings"]!.map((r) => [r.app, r.linksOn])).toEqual([["corsac", true], ["fennec", true], ["recall", false]]);
    expect(after["room-items"]).toEqual([expect.objectContaining({ id: t.item, pageId: null, refApp: "corsac", refType: "signed-document", refId: NDA, refSha256: PIN, refTitle: "Apex mutual NDA" })]);
    expect(after["visit-items"]).toEqual([expect.objectContaining({ itemId: t.item, sha256: PIN })]);
    expect(after["room-events"]!.map((e) => e.kind)).toContain("reference.refused");
  });

  it("keeps each space's \"Ask may read this space\"", async () => {
    const reads = async (dd: Db) => (await dd.select({ id: spaces.id, askReads: spaces.askReads }).from(spaces).where(inArray(spaces.id, [t.team!, t.client!]))).sort((a, b) => a.id.localeCompare(b.id));
    expect(await reads(fresh.db)).toEqual(await reads(getDb()));
    expect(await reads(fresh.db)).toEqual(expect.arrayContaining([{ id: t.client, askReads: false }, { id: t.team, askReads: true }]));
  });

  it("names a link's record in the link map, and writes it to the links table again", async () => {
    const map = raw.split("\n").filter((l) => l.includes(`"fromPageId":"${t.account}"`)).map((l) => JSON.parse(l.slice(l.indexOf("{"))) as { target: string; record: unknown });
    expect(map.map((l) => l.record)).toEqual(
      expect.arrayContaining([{ app: "fennec", type: "deal", id: DEAL }, { app: "recall", type: "meeting", id: MEETING }, { app: "corsac", type: "document", id: NDA }, null]),
    );
    const rows = async (dd: Db) =>
      (await dd.select({ target: links.target, app: links.targetApp, type: links.targetRecordType, id: links.targetRecordId, toPageId: links.toPageId }).from(links).where(eq(links.fromPageId, t.account))).sort((a, b) => a.target.localeCompare(b.target));
    expect(await rows(fresh.db)).toEqual(await rows(getDb()));
    expect((await rows(fresh.db)).filter((r) => r.app).map((r) => r.app).sort()).toEqual(["corsac", "fennec", "recall"]);
  });

  it("never carries Ask's log, and an answer saved from Ask arrives as a page, still marked as one", async () => {
    expect(RECORDS.map((r) => r.name)).not.toContain("ask-answers");
    expect(raw).not.toContain(t.answer);
    expect(await fresh.db.select().from(askAnswers).where(eq(askAnswers.organisationId, importer.organisationId))).toEqual([]);
    expect([...(await savedAnswers(fresh.db, importer.organisationId, [t.saved!, t.account!]))]).toEqual([t.saved]);
  });

  it("leaves the organisation's switches out of one space's export", () => {
    expect(spaceRaw).not.toContain("records/ask-settings.ndjson");
    expect(spaceRaw).not.toContain("records/suite-settings.ndjson");
    expect(spaceRaw).toContain('"askReads": true');
  });
});

describe("the records, between them (phase 2's, phase 3's and phase 4's)", () => {
  it("exercise every record the archive carries", () => {
    const empty = [...RECORDS.map((r) => r.name), ...ARTIFACT_TABLES.map((r) => r.name)].filter((n) => !covered[n]);
    expect(empty).toEqual([]);
  });
});
