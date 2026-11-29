/**
 * Export and import against the permission rule (§7.5, §16, §17: "export, and the organisation scope
 * on each"). An export reads only what its exporter can read, and is the managers' (or an admin's) to
 * take; an import is an admin's, and never writes into a space its person could not edit.
 *
 * And against what may never leave (§16.3, §16.4, the archive's records): a flagged version is
 * withheld, with its text, an artifact's files and anything a record would show of it; no verification
 * code, visitor's session, frame token or plaintext token is in an archive, while the links' hashes are,
 * which the archive's notes say plainly. Phase 3's: a space's export carries its own comments and
 * suggestions and no other space's, never anyone's notice settings, inbox, digest or who was told what,
 * and withholds a flagged comment and a suggestion holding a key, as it withholds a flagged version.
 */
import { createWriteStream, readFileSync } from "node:fs";
import path from "node:path";
import { pipeline } from "node:stream/promises";
import { gunzipSync } from "node:zlib";
import { createHash } from "node:crypto";
import { and, eq, inArray } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

vi.hoisted(() => {
  process.env.RESEND_API_KEY = "re_test_not_a_key";
  process.env.LIBRARY_EMAIL_FROM = "Library <library@example.test>";
});

import { getDb } from "@/lib/db/client";
import { withPageLock } from "@/lib/doc/log";
import { digests, frameTokens, invitees, notifications, pages, rooms, shareCodes, shareSessions, shares, spaces, textMentions, versions } from "@/lib/db/schema";
import { addComment } from "@/lib/comments/write";
import { newId } from "@/lib/ids";
import { setNoticeSettings, setTopicChoices } from "@/lib/notifications/choices";
import { setOrganisationDefaults } from "@/lib/notifications/defaults";
import { proposeEdit } from "@/lib/proposals/write";
import { setPageWatch } from "@/lib/watches/watch";
import { memberFrame } from "@/lib/artifacts/frames";
import { passStep, passStepIn } from "@/lib/outsiders/session";
import { requestCode, requestCodeIn } from "@/lib/outsiders/verify";
import { invite } from "@/lib/rooms/invitees";
import { addItem } from "@/lib/rooms/items";
import { createRoom, makeJoinLink, updateRoomSettings } from "@/lib/rooms/rooms";
import { createShare } from "@/lib/shares/write";
import { setAllowOutsideSharing } from "@/lib/spaces/write";
import { seedArtifact } from "@/lib/test/artifacts";
import { asBefore0096, writeDoc } from "@/lib/test/rooms";
import { RECORD_NAMES } from "./records";
import { uploadFilePage } from "@/lib/files/upload";
import { importArchive } from "@/lib/import/archive";
import { freshStore, removeTemp, tempDir } from "@/lib/import/test-fixtures";
import { trashPage } from "@/lib/pages/write";
import type { Viewer } from "@/lib/spaces/access";
import { chunks, makePdf } from "@/lib/test/pdf";
import { insertVersion } from "@/lib/write/versions";
import { seedOrg, seedPage, seedPerson, seedSpace } from "@/lib/test/shell-factories";
import { FORMAT, NOTES, type ArchiveFormat, type ArchiveLink, type ArchivePage, type ArchivePerson, type ArchiveVersion, type ManifestLine } from "./archive";
import { startExport } from "./export";
import { buildVault } from "./vault";
import { readTar } from "./tar";

const db = () => getDb();
const store = freshStore();

async function exportAs(viewer: Viewer, scope: { spaceId: string } | "organisation"): Promise<{ file: string; entries: Map<string, Buffer>; raw: Buffer } | { refused: string }> {
  const started = await startExport({ viewer, scope: scope === "organisation" ? { kind: "organisation" } : { kind: "space", spaceId: scope.spaceId } }, { store });
  if (!started.ok) return { refused: started.reason };
  const file = path.join(tempDir(), "x.tar.gz");
  await pipeline(started.stream, createWriteStream(file));
  const raw = gunzipSync(readFileSync(file));
  const entries = new Map<string, Buffer>();
  for await (const e of readTar((async function* () {
    yield raw;
  })())) {
    const parts: Buffer[] = [];
    for await (const c of e.body) parts.push(c);
    entries.set(e.name, Buffer.concat(parts));
  }
  return { file, entries, raw };
}

const json = <T>(b: Buffer | undefined) => JSON.parse(b!.toString("utf8")) as T;

describe("export and import hold to the permission rule", () => {
  let org: Awaited<ReturnType<typeof seedOrg>>;
  let admin: Viewer & { email: string };
  let manager: Viewer & { email: string };
  let editor: Viewer & { email: string };
  let outsider: Viewer & { email: string };
  const s: Record<string, { id: string; slug: string }> = {};
  const p: Record<string, string> = {};
  let secretHash: string;

  beforeAll(async () => {
    org = await seedOrg();
    admin = await seedPerson(org, { role: "admin" });
    manager = await seedPerson(org);
    editor = await seedPerson(org);
    outsider = await seedPerson(org);
    s.open = await seedSpace(org, { visibility: "org", members: [[manager.id, "manage"], [editor.id, "edit"]] });
    // Private shuts admins out too (§8.2); the admins rung shuts out members.
    s.private = await seedSpace(org, { visibility: "private", members: [[outsider.id, "manage"]] });
    s.admins = await seedSpace(org, { visibility: "admins", members: [[admin.id, "manage"]] });
    p.secret = (await seedPage(org, s.private.id, { title: "Secret page", authorId: outsider.id, markdown: "The secret plans for March.\n" })).id;
    p.adminOnly = (await seedPage(org, s.admins.id, { title: "Admin page", authorId: admin.id, markdown: "Only for managers.\n" })).id;
    const secretPdf = await uploadFilePage({ actor: { ...outsider, kind: "person" }, spaceId: s.private.id, fileName: "secret.pdf", body: chunks(makePdf(["secret figures"])) }, { store });
    if (!secretPdf.ok) throw new Error(secretPdf.message);
    secretHash = secretPdf.hash;
    p.secretPdf = secretPdf.pageId;

    p.home = (await seedPage(org, s.open.id, { title: "Home", authorId: editor.id, sortKey: "a0" })).id;
    p.child = (await seedPage(org, s.open.id, { title: "Child", parentId: p.home, authorId: manager.id, sortKey: "a1" })).id;
    p.old = (await seedPage(org, s.open.id, { title: "Old", authorId: manager.id, sortKey: "a2" })).id;
    const text = `See [[${s.private.slug}:Secret page]], [[${s.admins.slug}:Admin page]], [[Child]] and [[Nobody]].\n`;
    await withPageLock(db(), p.home, (tx) => insertVersion(tx, { organisationId: org.id, pageId: p.home!, markdown: text, authorIds: [editor.id], channel: "import" }));
    await trashPage(db(), manager, p.old);
    const pdf = await uploadFilePage({ actor: { ...manager, kind: "person" }, spaceId: s.open.id, fileName: "open.pdf", body: chunks(makePdf(["open figures"])) }, { store });
    if (!pdf.ok) throw new Error(pdf.message);
    p.openPdf = pdf.pageId;
  });

  afterAll(removeTemp);

  it("a manager's export of an org space has everything in it they can read, and nothing else", async () => {
    const out = await exportAs(manager, { spaceId: s.open.id });
    if ("refused" in out) throw new Error(out.refused);
    const exported = [...out.entries.keys()].filter((n) => n.endsWith("/page.json")).map((n) => json<ArchivePage>(out.entries.get(n)).id);
    const inSpace = (await db().select({ id: pages.id }).from(pages).where(eq(pages.spaceId, s.open.id))).map((r) => r.id);
    // Everything in the space, the trashed page and the file page included.
    expect(exported.sort()).toEqual(inSpace.sort());
    expect(exported).toEqual(expect.arrayContaining([p.old, p.openPdf]));
    // Nothing from any space they cannot read: no page, no id, no text, no bytes.
    const raw = out.raw.toString("latin1");
    for (const id of [p.secret, p.adminOnly, p.secretPdf, s.private.id, s.admins.id, secretHash]) expect(raw).not.toContain(id);
    expect(raw).not.toContain("secret plans");
    expect(raw).not.toContain("Only for managers");
    expect([...out.entries.keys()].filter((n) => n.startsWith("spaces/"))).toEqual([`spaces/${s.open.id}.json`]);
    // A link into a space they cannot read keeps only the words they can read in the doc.
    const links = out.entries.get("links.ndjson")!.toString("utf8").trim().split("\n").map((l) => JSON.parse(l) as ArchiveLink);
    const toSecret = links.find((l) => l.target.endsWith("Secret page"))!;
    expect(toSecret).toMatchObject({ toPageId: null, targetSpaceId: null });
    expect(links.find((l) => l.target === "Child")).toMatchObject({ toPageId: p.child, outside: false });
    // People: only those its rows name.
    const people = json<ArchivePerson[]>(out.entries.get("people.json")).map((x) => x.id).sort();
    expect(people).toEqual([manager.id, editor.id].sort());
  });

  it("only a space's managers (or a manager) export it, and only a manager the organisation", async () => {
    expect(await exportAs(editor, { spaceId: s.open.id })).toEqual({ refused: "forbidden" });
    expect(await exportAs(outsider, { spaceId: s.open.id })).toEqual({ refused: "forbidden" });
    expect(await exportAs(manager, { spaceId: s.private.id })).toEqual({ refused: "not-found" });
    expect(await exportAs(admin, { spaceId: s.private.id })).toEqual({ refused: "not-found" });
    expect(await exportAs(manager, "organisation")).toEqual({ refused: "forbidden" });
    const other = await seedOrg();
    const otherAdmin = await seedPerson(other, { role: "admin" });
    expect(await exportAs(otherAdmin, { spaceId: s.open.id })).toEqual({ refused: "not-found" });

    const asAdmin = await exportAs(admin, { spaceId: s.open.id });
    expect("entries" in asAdmin).toBe(true);
    // The organisation, as an admin: every space they can read, and another person's private space is not one.
    const all = await exportAs(admin, "organisation");
    if ("refused" in all) throw new Error(all.refused);
    expect([...all.entries.keys()].filter((n) => n.startsWith("spaces/")).sort()).toEqual([`spaces/${s.admins.id}.json`, `spaces/${s.open.id}.json`].sort());
    expect(all.raw.toString("latin1")).not.toContain("secret plans");
    expect(all.raw.toString("latin1")).not.toContain(secretHash);
  });

  it("a vault of the space (build-phase §10 item 6) is anyone's who reads it, and holds nothing of a space they cannot", async () => {
    // The private space is the outsider's alone and the admins' rung the admin's: each vault brings along only what its reader reads.
    for (const who of [manager, editor, outsider, admin]) {
      const vault = await buildVault(db(), who, s.open.id);
      if (!vault) throw new Error("no vault");
      const all = vault.entries.map((e) => `${e.path}\n${e.kind === "note" ? e.text : e.hash}`).join("\n");
      const readsPrivate = who === outsider;
      const readsAdmins = who === admin;
      for (const id of [p.secret, p.secretPdf, s.private.id, secretHash]) expect(all.includes(id), id).toBe(readsPrivate && id === p.secret);
      expect(all.includes("secret plans")).toBe(readsPrivate);
      expect(all.includes(p.adminOnly!)).toBe(readsAdmins);
      expect(all.includes("Only for managers")).toBe(readsAdmins);
      // A link into a space the reader cannot read keeps the words written, and is no link.
      const home = vault.entries.find((e) => e.kind === "note" && e.pageId === p.home);
      const text = home && home.kind === "note" ? home.text : "";
      if (!readsPrivate) expect(text).toContain(`See ${s.private.slug}:Secret page,`);
      expect(text.includes(`|${s.private.slug}:Secret page]]`)).toBe(readsPrivate);
      // The trash stays behind.
      expect(vault.entries.some((e) => e.pageId === p.old)).toBe(false);
    }
    expect(await buildVault(db(), manager, s.private.id)).toBeNull();
    expect(await buildVault(db(), admin, s.private.id)).toBeNull();
    const other = await seedPerson(await seedOrg(), { role: "admin" });
    expect(await buildVault(db(), other, s.open.id)).toBeNull();
  });

  it("only a manager imports, and an import never writes into a space its person cannot edit", async () => {
    const out = await exportAs(manager, { spaceId: s.open.id });
    if ("refused" in out) throw new Error(out.refused);
    expect(await importArchive({ importer: manager, file: out.file }, { store })).toMatchObject({ ok: false, reason: "forbidden" });

    // The space is here already, and the admin manages it (the org rung: an org admin manages every space it reads,
    // `spaceRightFor`): it is taken as the space it is, and nothing in it is doubled.
    const before = (await db().select({ id: pages.id }).from(pages).where(eq(pages.spaceId, s.open.id))).length;
    const here = await importArchive({ importer: admin, file: out.file }, { store });
    if (!here.ok) throw new Error(here.message);
    expect(here.spaces).toEqual([{ id: s.open.id, name: expect.any(String), slug: expect.any(String), outcome: "existing" }]);
    expect(here.pages.imported).toBe(0);
    expect((await db().select({ id: pages.id }).from(pages).where(eq(pages.spaceId, s.open.id))).length).toBe(before);

    // In another organisation on this install, its ids belong to someone else's space: refused too.
    const target = await seedOrg();
    const targetAdmin = await seedPerson(target, { role: "admin" });
    const r = await importArchive({ importer: targetAdmin, file: out.file }, { store });
    if (!r.ok) throw new Error(r.message);
    expect(r.spaces).toEqual([{ id: s.open.id, name: expect.any(String), outcome: "skipped", note: expect.stringMatching(/another organisation/) }]);
    expect(r.pages.imported).toBe(0);
    expect(await db().select({ id: pages.id }).from(pages).where(eq(pages.organisationId, target.id))).toEqual([]);
    expect(await db().select({ id: spaces.id }).from(spaces).where(eq(spaces.organisationId, target.id))).toEqual([]);
  });
});

describe("what never leaves in an archive (§16.3, §16.4)", () => {
  const KEY = "AKIAIOSFODNN7EXAMPLE";
  const sha = (s: string) => createHash("sha256").update(s).digest("hex");
  let out: { file: string; entries: Map<string, Buffer>; raw: Buffer };
  const plain: Record<string, string> = {};
  const hashes: Record<string, string> = {};
  let terms: string;
  let flaggedArtifact: string;
  let flaggedIds: string[];

  beforeAll(async () => {
    const db = getDb();
    const org = await seedOrg();
    const owner = await seedPerson(org, { name: "Ada Owner" });
    const space = await seedSpace(org, { kind: "client", name: "Apex", visibility: "private", members: [[owner.id, "manage"]] });
    await setAllowOutsideSharing(db, owner, space.id, true);
    // A doc whose second version holds a key, and an artifact whose only version holds one in its stylesheet.
    terms = await writeDoc(org, space.id, owner, "Terms", "# Terms\n\nThe clean first cut.", `# Terms\n\nThe deploy key is ${KEY}, for now.`);
    flaggedArtifact = (await seedArtifact(owner, space.id, { title: "Leaky deck", html: '<html><head><link rel="stylesheet" href="s.css"></head><body><p>Secret deck body</p></body></html>', files: [{ path: "s.css", bytes: Buffer.from(`/* ${KEY} */ p { color: red }`) }] }, { store })).pageId;
    flaggedIds = (await db.select({ id: versions.id }).from(versions).where(and(inArray(versions.pageId, [terms, flaggedArtifact]), eq(versions.credentialFlagged, true)))).map((v) => v.id);
    expect(flaggedIds).toHaveLength(2);

    // A share link on the clean cut with a password and verification, a code asked for and a session passed.
    const link = await createShare(db, owner, terms, { kind: "link", version: 1, expiresInDays: 7, password: "correct horse battery staple", verify: true, label: null });
    if (!link.ok) throw new Error(link.message);
    plain.share = link.link!.split("/").pop()!;
    const [share] = await db.select().from(shares).where(eq(shares.id, link.shareId));
    hashes.share = share!.tokenHash!;
    hashes.password = share!.passwordHash!;
    expect(await requestCode(db, share!, `board.${plain.share.slice(0, 6).toLowerCase()}@apex.test`)).toMatchObject({ ok: true });
    plain.shareSession = (await passStep(db, share!, plain.share, undefined, { email: "board@apex.test" })).value;

    // A room with an invitee, a join link, a code and a session of its own.
    const roomId = await asBefore0096(await createRoom(db, owner, { spaceId: space.id, preset: "deal", name: "Apex: the terms", preparedFor: "Apex" }), db);
    await addItem(db, owner, roomId, { pageId: terms, version: 1, title: "Terms" });
    const invited = await invite(db, owner, roomId, { name: "Willem", email: "willem@apex.test", send: false });
    plain.invitee = invited.link.split("/").filter(Boolean).pop()!;
    const [row] = await db.select().from(invitees).where(eq(invitees.id, invited.inviteeId));
    hashes.invitee = row!.tokenHash;
    await updateRoomSettings(db, owner, roomId, { name: "Apex: the terms", preparedFor: "", contactEmail: "", expiresOn: "", verifyEveryVisit: true, allowedDomains: "apex.test", blockedDomains: "", selfInvite: true, retentionDays: "" });
    plain.join = (await makeJoinLink(db, owner, roomId)).split("/").filter(Boolean).pop()!;
    hashes.join = sha(plain.join);
    // Both links are kept sealed so a manager can copy them again (0044); the sealed boxes never leave either.
    plain.inviteeSealed = row!.tokenSealed!;
    plain.joinSealed = (await db.select({ sealed: rooms.joinTokenSealed }).from(rooms).where(eq(rooms.id, roomId)))[0]!.sealed!;
    const scope = { kind: "room" as const, roomId, inviteeId: invited.inviteeId, organisationId: org.id };
    expect(await requestCodeIn(db, scope, `willem.${plain.invitee.slice(0, 6).toLowerCase()}@apex.test`)).toMatchObject({ ok: true });
    plain.roomSession = (await passStepIn(db, scope, `/r/${plain.invitee}/`, undefined, { email: "willem@apex.test" })).value;
    // A frame token for the artifact's member view.
    const frame = await memberFrame(db, owner, flaggedArtifact, { version: 1 });
    if (frame.ok) plain.frame = frame.token;

    for (const r of await db.select({ h: shareCodes.codeHash }).from(shareCodes).where(eq(shareCodes.organisationId, org.id))) hashes[`code-${r.h.slice(0, 8)}`] = r.h;
    for (const r of await db.select({ id: shareSessions.id }).from(shareSessions).where(eq(shareSessions.organisationId, org.id))) hashes[`session-${r.id.slice(0, 8)}`] = r.id;
    for (const r of await db.select({ id: frameTokens.id }).from(frameTokens).where(eq(frameTokens.organisationId, org.id))) hashes[`frame-${r.id.slice(0, 8)}`] = r.id;
    expect(Object.keys(hashes).filter((k) => k.startsWith("code-"))).toHaveLength(2);
    expect(Object.keys(hashes).filter((k) => k.startsWith("session-"))).toHaveLength(2);

    const got = await exportAs(owner, { spaceId: space.id });
    if ("refused" in got) throw new Error(got.refused);
    out = got;
  });

  it("withholds a flagged version whole: its text, an artifact's files, and its entry says why", () => {
    const raw = out.raw.toString("latin1");
    expect(raw).not.toContain(KEY);
    expect(raw).not.toContain("Secret deck body");
    for (const id of flaggedIds) {
      const name = [...out.entries.keys()].find((n) => /versions\/\d+\.json$/.test(n) && json<ArchiveVersion>(out.entries.get(n)).id === id)!;
      const v = json<ArchiveVersion>(out.entries.get(name));
      expect(v).toMatchObject({ content: "withheld", blobHash: null, withheld: { reason: "credential-flagged" } });
      expect(v.artifact ?? null).toBeNull();
      expect(out.entries.has(name.replace(/\.json$/, ".md"))).toBe(false);
    }
    const listed = out.entries.get("manifest.ndjson")!.toString("utf8").trim().split("\n").slice(1).map((l) => JSON.parse(l) as ManifestLine);
    expect(listed.filter((l) => "withheld" in l).map((l) => ("withheld" in l ? l.withheld.versionId : null)).sort()).toEqual([...flaggedIds].sort());
    // A record pinned to the clean cut keeps it; nothing names the flagged one's content.
    const items = out.entries.get("records/room-items.ndjson")!.toString("utf8").trim().split("\n").map((l) => JSON.parse(l) as { pageId: string; versionId: string | null });
    expect(items.map((i) => i.pageId)).toEqual([terms]);
  });

  it("holds no verification code, visitor's session, frame token or plaintext token", () => {
    const raw = out.raw.toString("latin1");
    expect([...out.entries.keys()].filter((n) => n.startsWith("records/")).map((n) => n.slice(8, -7)).every((n) => RECORD_NAMES.includes(n))).toBe(true);
    for (const n of ["share-codes", "share-sessions", "frame-tokens", "outsider-attempts", "notifications"]) expect(out.entries.has(`records/${n}.ndjson`)).toBe(false);
    for (const [what, value] of Object.entries(plain)) expect(raw, what).not.toContain(value);
    for (const [what, value] of Object.entries(hashes).filter(([k]) => /^(code|session|frame)-/.test(k))) expect(raw, what).not.toContain(value);
  });

  it("holds the links' hashes, so they keep working where it is imported, and says so plainly", () => {
    const raw = out.raw.toString("latin1");
    for (const what of ["share", "password", "invitee", "join"]) expect(raw, what).toContain(hashes[what]!);
    const format = json<ArchiveFormat>(out.entries.get("format.json"));
    expect(format).toMatchObject({ format: FORMAT, notes: NOTES });
    expect(format.notes![0]).toMatch(/^This archive holds working links\./);
  });
});

describe("phase 3's records in an archive: only the space's own, and never what may not leave", () => {
  const KEY = "AKIAIOSFODNN7EXAMPLE";
  let out: { file: string; entries: Map<string, Buffer>; raw: Buffer };
  const t: Record<string, string> = {};
  const lines = (name: string) => (out.entries.get(name)?.toString("utf8").trim().split("\n").filter(Boolean) ?? []).map((l) => JSON.parse(l) as Record<string, unknown>);

  beforeAll(async () => {
    const db = getDb();
    const org = await seedOrg();
    const admin = await seedPerson(org, { role: "admin" });
    const manager = await seedPerson(org, { name: "Mia Manager" });
    const other = await seedPerson(org, { name: "Oli Other" });
    const space = await seedSpace(org, { visibility: "private", members: [[manager.id, "manage"]] });
    // Another space the manager reads, which this export is not of.
    const elsewhere = await seedSpace(org, { visibility: "private", members: [[other.id, "manage"], [manager.id, "read"]] });
    t.page = (await seedPage(org, space.id, { title: "Plan", authorId: manager.id, markdown: "# Plan\n\nShip in March.\n" })).id;
    t.there = (await seedPage(org, elsewhere.id, { title: "Elsewhere", authorId: other.id, markdown: "# Elsewhere\n\nNot in this export.\n" })).id;
    const as = (p: { id: string }) => ({ actor: { id: p.id, kind: "person" as const }, organisationId: org.id });
    const ok = <T extends { ok: boolean }>(r: T) => {
      if (!r.ok) throw new Error(JSON.stringify(r));
      return r as Extract<T, { ok: true }>;
    };

    // In the space: a comment, a comment holding a key, and a suggestion holding one.
    t.clean = ok(await addComment({ ...as(manager), pageId: t.page, body: "March is tight.", anchor: { kind: "page" }, idempotencyKey: newId("job") })).threadId;
    t.leaked = ok(await addComment({ ...as(manager), pageId: t.page, body: `Deploy with ${KEY}.`, anchor: { kind: "page" }, idempotencyKey: newId("job") })).commentId;
    t.flagged = ok(await proposeEdit({ ...as(manager), pageId: t.page, baseVersion: 1, markdown: `# Plan\n\nShip in March with ${KEY}.\n`, idempotencyKey: newId("job") })).proposalId;
    // In the other space: a comment, a suggestion and a watch, none of them this export's.
    t.thereThread = ok(await addComment({ ...as(other), pageId: t.there, body: "Only for the other space.", anchor: { kind: "page" }, idempotencyKey: newId("job") })).threadId;
    t.thereProposal = ok(await proposeEdit({ ...as(other), pageId: t.there, baseVersion: 1, markdown: "# Elsewhere\n\nStill not in this export.\n", idempotencyKey: newId("job") })).proposalId;
    await setPageWatch(db, manager, t.there, "page");
    // Everyone's settings, an inbox entry, a digest sent and who was told of a mention: none of it a space's.
    await setNoticeSettings(db, manager, { digest: "off" });
    await setTopicChoices(db, manager, "reply", { inbox: false, email: "off" });
    await setOrganisationDefaults(db, admin, { digestHour: 6 });
    t.inbox = `Inbox ${newId("job")}`;
    await db.insert(notifications).values({ id: newId("ntf"), organisationId: org.id, userId: manager.id, kind: "comment.reply", title: t.inbox, href: `/p/${t.page}`, pageId: t.page, dedupeKey: t.inbox });
    await db.insert(digests).values({ organisationId: org.id, userId: manager.id, localDate: "2026-11-02", entries: 1, state: "sent", sentAt: new Date() });
    const [v] = await db.select({ id: versions.id }).from(versions).where(eq(versions.pageId, t.page));
    await db.insert(textMentions).values({ organisationId: org.id, pageId: t.page, versionId: v!.id, version: 1, userId: manager.id, outcome: "self" });

    const got = await exportAs(manager, { spaceId: space.id });
    if ("refused" in got) throw new Error(got.refused);
    out = got;
  });

  afterAll(removeTemp);

  it("carries the space's own comments and suggestions, and nothing of another space's", () => {
    // Both threads are the page's; the one whose only comment holds a key keeps its row and leaves its comment behind.
    expect(lines("records/comment-threads.ndjson").map((r) => r.pageId)).toEqual([t.page, t.page]);
    expect(lines("records/comments.ndjson").map((r) => r.threadId)).toEqual([t.clean]);
    expect(out.entries.has("records/proposals.ndjson")).toBe(false);
    expect(out.entries.has("records/watches.ndjson")).toBe(false);
    const raw = out.raw.toString("latin1");
    for (const id of [t.there!, t.thereThread!, t.thereProposal!]) expect(raw).not.toContain(id);
    expect(raw).not.toContain("Only for the other space");
    expect(raw).not.toContain("Still not in this export");
  });

  it("withholds a comment and a suggestion holding a key, as a flagged version, and lists each", () => {
    expect(out.raw.toString("latin1")).not.toContain(KEY);
    const listed = out.entries.get("manifest.ndjson")!.toString("utf8").trim().split("\n").slice(1).map((l) => JSON.parse(l) as ManifestLine);
    const held = listed.flatMap((l) => ("withheld" in l ? [l.withheld] : []));
    expect(held).toEqual(
      expect.arrayContaining([
        { pageId: t.page, versionId: null, number: null, comment: t.leaked, reason: "credential-flagged", detail: null },
        { pageId: t.page, versionId: null, number: null, proposal: t.flagged, reason: "credential-flagged", detail: null },
      ]),
    );
    expect(held).toHaveLength(2);
  });

  it("never carries anyone's notice settings in a space's export, nor an inbox, a digest sent or who was told what", () => {
    for (const n of ["notice-settings", "notification-choices", "notice-defaults", "notice-default-choices"]) expect(out.entries.has(`records/${n}.ndjson`), n).toBe(false);
    for (const n of ["notifications", "digests", "text-mentions"]) expect(RECORD_NAMES).not.toContain(n);
    expect([...out.entries.keys()].filter((n) => n.startsWith("records/")).every((n) => RECORD_NAMES.includes(n.slice(8, -7)))).toBe(true);
    expect(out.raw.toString("latin1")).not.toContain(t.inbox);
  });

  it("says plainly that an archive holds people's notification settings, and that importing it tells nobody", () => {
    const format = json<ArchiveFormat>(out.entries.get("format.json"));
    expect(format.format).toBe(FORMAT);
    expect(format.notes!.some((n) => /notification settings: what they watch/.test(n) && /importing it tells nobody anything/.test(n))).toBe(true);
  });
});
