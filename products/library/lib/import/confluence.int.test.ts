/**
 * The Confluence importer (design §18 phase 5) against a real database, with the two synthetic exports
 * in `fixtures/confluence/`: the HTML export (zipped, as Confluence gives it) and the XML export (every
 * version). Each: a dry run that writes nothing, a run that makes the tree, its versions with their
 * authors and times, files and images, Library links and macros kept as text, every version handed to
 * the outside-text mark, and a second run that writes nothing new; the XML export's newer copy adds
 * only its new version.
 */
import { readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import path from "node:path";
import JSZip from "jszip";
import { and, asc, eq, inArray } from "drizzle-orm";
import { beforeAll, describe, expect, it } from "vitest";
import { getDb } from "@/lib/db/client";
import { audit, blobRefs, links, pages, spaces, users, versions } from "@/lib/db/schema";
import { newId } from "@/lib/ids";
import { seedOrg, seedPerson } from "@/lib/test/shell-factories";
import { importConfluence, type ConfluenceReport } from "./confluence";
import { filesFrom, openExport, type ExportFiles } from "./export-files";
import { freshStore, tempDir } from "./test-fixtures";

const db = () => getDb();
const store = freshStore();
const FIXTURES = path.join(__dirname, "fixtures", "confluence");

/** Every file under a fixture's folder, by its path inside it. */
function fixtureFiles(name: string): Map<string, Buffer> {
  const root = path.join(FIXTURES, name);
  const out = new Map<string, Buffer>();
  const walk = (dir: string) => {
    for (const entry of readdirSync(path.join(root, dir)).sort()) {
      const rel = dir ? `${dir}/${entry}` : entry;
      if (statSync(path.join(root, rel)).isDirectory()) walk(rel);
      else out.set(rel, readFileSync(path.join(root, rel)));
    }
  };
  walk("");
  return out;
}

const inMemory = (files: Map<string, Buffer>): ExportFiles => filesFrom(new Map([...files].map(([k, v]) => [k, async () => v])));

/** Each version an import hands to the outside-text mark. */
function marker() {
  const marked: string[] = [];
  return { marked, markOutside: async (_tx: unknown, at: { versionId: string }) => void marked.push(at.versionId) };
}

const ok = (r: Awaited<ReturnType<typeof importConfluence>>): ConfluenceReport => {
  if (!r.ok) throw new Error(r.message);
  return r;
};

async function spaceNamed(orgId: string, name: string) {
  const [s] = await db().select().from(spaces).where(and(eq(spaces.organisationId, orgId), eq(spaces.name, name)));
  return s;
}

async function pagesOf(spaceId: string) {
  const all = await db().select().from(pages).where(eq(pages.spaceId, spaceId));
  const byKey = new Map(all.map((p) => [p.importKey!, p]));
  return { all, byKey, page: (key: string) => byKey.get(key)! };
}

const versionsOf = (pageId: string) => db().select().from(versions).where(eq(versions.pageId, pageId)).orderBy(asc(versions.number));

describe("the Confluence importer, from the HTML export", () => {
  let org: Awaited<ReturnType<typeof seedOrg>>;
  let admin: Awaited<ReturnType<typeof seedPerson>>;
  let files: ExportFiles;
  const space = { name: "Northwind Handbook", type: "team", visibility: "org" };

  beforeAll(async () => {
    org = await seedOrg();
    admin = await seedPerson(org, { role: "admin" });
    // As Confluence gives it: a zip holding the space's folder.
    const zip = new JSZip();
    for (const [rel, bytes] of fixtureFiles("html")) zip.file(rel, bytes);
    const file = path.join(tempDir(), "Confluence-space-export.html.zip");
    writeFileSync(file, await zip.generateAsync({ type: "nodebuffer" }));
    files = await openExport(file);
  });

  it("refuses anyone but a manager", async () => {
    const member = await seedPerson(org);
    expect(await importConfluence({ importer: member, files, space, dryRun: true }, { store })).toMatchObject({ ok: false, reason: "forbidden" });
  });

  it("says what a dry run would make, and writes nothing", async () => {
    const m = marker();
    const r = ok(await importConfluence({ importer: admin, files, space, dryRun: true }, { store, markOutside: m.markOutside }));
    expect(r).toMatchObject({ dryRun: true, format: "html", spaceKey: "NW", from: "Northwind Handbook", space: { outcome: "create", slug: "northwind-handbook" }, made: 5, files: 1, versions: 5, images: 1, macrosKeptAsText: { gliffy: 1, toc: 1 } });
    expect(m.marked).toHaveLength(0);
    expect(await spaceNamed(org.id, "Northwind Handbook")).toBeUndefined();
  });

  it("makes the space, its tree, one version a page by who changed it last, its files and images, and Library links", async () => {
    const m = marker();
    const r = ok(await importConfluence({ importer: admin, files, space, dryRun: false }, { store, markOutside: m.markOutside }));
    expect(r).toMatchObject({ space: { outcome: "created" }, made: 5, added: 0, files: 1, versions: 5, images: 1, upToDate: 0 });
    expect(r.skipped).toEqual([]);
    const s = (await spaceNamed(org.id, "Northwind Handbook"))!;
    const { all, page } = await pagesOf(s.id);
    expect(all).toHaveLength(5);
    const home = page("confluence:NW:98306");
    const start = page("confluence:NW:98310");
    const safety = page("confluence:NW:98320");
    const pdf = page("confluence:NW:98310:163842");
    expect([home.parentId, start.parentId, safety.parentId, pdf.parentId, page("confluence:NW:98315").parentId]).toEqual([null, home.id, start.id, start.id, home.id]);
    expect([start.title, pdf.title, pdf.kind]).toEqual(["Getting started", "safety-checklist.pdf", "file"]);
    // Never changed in Confluence: as old as the day it was made.
    expect(safety.createdAt).toEqual(new Date("2026-10-04T00:00:00Z"));

    const [v] = await versionsOf(start.id);
    expect(v).toMatchObject({ number: 1, channel: "import", authorIds: [], importedAuthor: "Bea Marsh", importedBy: admin.id, note: "From Confluence's HTML export" });
    expect(v!.createdAt).toEqual(new Date("2026-10-05T00:00:00Z"));
    const md = v!.markdown!;
    expect(md).toContain("[[Safety rules]]");
    expect(md).toContain("[[safety-checklist.pdf|safety checklist]]");
    expect(md).toContain("[[Contacts]]");
    expect(md).toContain("[the public site](https://example.com/handbook?a=1)");
    expect(md).toMatch(new RegExp(`!\\[Floor plan of the warehouse\\]\\(/api/pages/${start.id}/images/[0-9a-f]{64}\\)`));
    expect(md).toContain('Confluence\'s "gliffy" macro could not be shown in Library. Its text is below.');
    // An anchor naming none of its page's headings is dropped: the link opens the page.
    expect((await versionsOf(safety.id))[0]!.markdown).toContain("Back to [[Getting started|Your first day]].");
    // The image belongs to its page; the PDF is a file page of its own.
    expect(await db().select().from(blobRefs).where(eq(blobRefs.pageId, start.id))).toHaveLength(1);
    const [file] = await versionsOf(pdf.id);
    expect(file).toMatchObject({ fileName: "safety-checklist.pdf", channel: "import" });
    expect(file!.blobHash).toMatch(/^[0-9a-f]{64}$/);
    // The links resolve: the graph and backlinks see them.
    const out = await db().select().from(links).where(eq(links.fromPageId, start.id));
    expect(out.map((l) => l.toPageId).sort()).toEqual([page("confluence:NW:98315").id, pdf.id, safety.id].sort());
    // Every version handed to the outside-text mark, once.
    expect(m.marked).toHaveLength(5);
    expect(new Set(m.marked).size).toBe(5);
    const [row] = await db().select().from(audit).where(and(eq(audit.organisationId, org.id), eq(audit.action, "import.confluence")));
    expect(row).toMatchObject({ actorId: admin.id, subjectKind: "space", subjectId: s.id });
  });

  it("writes nothing new on a second run", async () => {
    const m = marker();
    const r = ok(await importConfluence({ importer: admin, files, space, dryRun: false }, { store, markOutside: m.markOutside }));
    expect(r).toMatchObject({ space: { outcome: "existing" }, made: 0, added: 0, versions: 0, images: 0, upToDate: 5 });
    expect(m.marked).toHaveLength(0);
    const s = (await spaceNamed(org.id, "Northwind Handbook"))!;
    const ids = (await pagesOf(s.id)).all.map((p) => p.id);
    expect(await db().select({ id: versions.id }).from(versions).where(inArray(versions.pageId, ids))).toHaveLength(5);
  });
});

describe("the Confluence importer, from the XML export", () => {
  let org: Awaited<ReturnType<typeof seedOrg>>;
  let admin: Awaited<ReturnType<typeof seedPerson>>;
  let ada: string;
  let exported: Map<string, Buffer>;
  const space = { name: "Handbook", type: "team", visibility: "org" };

  beforeAll(async () => {
    org = await seedOrg();
    admin = await seedPerson(org, { role: "admin" });
    // Ada is a person here (an address is unique on an install, so hers is this run's own); Bea is not.
    const email = `ada@${org.domain}`;
    ada = newId("usr");
    await db().insert(users).values({ id: ada, organisationId: org.id, email, name: "Ada Quill", role: "member" });
    exported = fixtureFiles("xml");
    exported.set("entities.xml", Buffer.from(exported.get("entities.xml")!.toString("utf8").replaceAll("ada@northwind.test", email)));
  });

  it("says what a dry run would make, and writes nothing", async () => {
    const r = ok(await importConfluence({ importer: admin, files: inMemory(exported), space, dryRun: true }, { store }));
    expect(r).toMatchObject({ format: "xml", spaceKey: "NW", space: { outcome: "create" }, made: 5, files: 1, versions: 8, images: 1, trashed: 1, notImported: { blogPosts: 1, comments: 1, drafts: 1 } });
    expect(await spaceNamed(org.id, "Handbook")).toBeUndefined();
  });

  it("brings every version with its author and time, the trash, each attachment's versions, and Library links", async () => {
    const m = marker();
    const r = ok(await importConfluence({ importer: admin, files: inMemory(exported), space, dryRun: false }, { store, markOutside: m.markOutside }));
    expect(r).toMatchObject({ space: { outcome: "created" }, made: 5, versions: 8, images: 1, trashed: 1, macrosKeptAsText: { gliffy: 1 } });
    expect(r.skipped).toEqual([]);
    expect(m.marked).toHaveLength(8);
    const s = (await spaceNamed(org.id, "Handbook"))!;
    const { page } = await pagesOf(s.id);
    const start = page("confluence:NW:98310");
    expect(start.createdAt).toEqual(new Date("2026-10-01T09:30:00Z"));
    const vs = await versionsOf(start.id);
    expect(vs.map((v) => [v.number, v.createdAt.toISOString(), v.authorIds, v.importedAuthor])).toEqual([
      [1, "2026-10-01T09:30:00.000Z", [ada], null],
      [2, "2026-10-03T11:00:00.000Z", [], "Bea Marsh"],
      [3, "2026-10-05T14:00:00.000Z", [ada], null],
    ]);
    expect(vs.map((v) => v.note)).toEqual(["Confluence version 1", "Confluence version 2: Added the floor plan (author: Bea Marsh <bea@northwind.test>)", "Confluence version 3: Fixed the steps"]);
    expect(vs[0]!.markdown).toBe("## Your first day\n\nCollect your badge.\n");
    expect(vs[1]!.markdown).toMatch(new RegExp(`/api/pages/${start.id}/images/[0-9a-f]{64}`));
    expect(vs[2]!.markdown).toContain("Read the [[Safety rules]], then sign the [[safety-checklist.pdf|safety checklist]].");
    expect(vs[2]!.markdown).toContain("See the leave policy in the HR space.");
    expect((await versionsOf(page("confluence:NW:98320").id))[0]!.markdown).toContain("Back to [[Getting started]].");
    // The trash came across; the draft did not.
    expect(page("confluence:NW:98330").trashedAt).not.toBeNull();
    expect((await pagesOf(s.id)).all.some((p) => p.title === "Draft ideas")).toBe(false);
    const pdf = await versionsOf(page("confluence:NW:98310:163842").id);
    expect(pdf.map((v) => [v.number, v.createdAt.toISOString(), v.fileName, v.authorIds])).toEqual([
      [1, "2026-10-01T09:20:00.000Z", "safety-checklist.pdf", [ada]],
      [2, "2026-10-05T13:50:00.000Z", "safety-checklist.pdf", [ada]],
    ]);
    expect(pdf[0]!.blobHash).not.toBe(pdf[1]!.blobHash);
  });

  it("writes nothing new on a second run, and only the new version from a newer export", async () => {
    const again = ok(await importConfluence({ importer: admin, files: inMemory(exported), space, dryRun: false }, { store }));
    expect(again).toMatchObject({ made: 0, added: 0, versions: 0, upToDate: 5 });

    // A later export: Bea made version 4, so version 3 is now a historical version of the page.
    let xml = exported.get("entities.xml")!.toString("utf8");
    const current = /<object class="Page"[^>]*>\n<id name="id">98310<\/id>[\s\S]*?<\/object>/.exec(xml)![0];
    const historical = current
      .replace("<id name=\"id\">98310</id>", "<id name=\"id\">98313</id>")
      .replace(/<property name="(parent|position)"[^\n]*\n/g, "")
      .replace("<property name=\"contentStatus\">", '<property name="originalVersion" class="Page" package="com.atlassian.confluence.pages"><id name="id">98310</id></property>\n<property name="contentStatus">');
    const newer = current
      .replace("<property name=\"version\">3</property>", "<property name=\"version\">4</property>")
      .replace(/<property name="lastModificationDate">[^<]*<\/property>/, "<property name=\"lastModificationDate\">2026-10-07 09:00:00.000</property>")
      .replace(/(<property name="lastModifier"[^>]*><id name="key"><!\[CDATA\[)[^\]]*/, "$1ff8080817b1a0002")
      .replace("Fixed the steps", "Added parking");
    const body = /<object class="BodyContent"[^>]*>\n<id name="id">\d+<\/id>\n<property name="body">[\s\S]*?<id name="id">98310<\/id><\/property>\n<property name="bodyType">2<\/property>\n<\/object>/.exec(xml)![0];
    const oldBody = body.replace(/<id name="id">\d+<\/id>/, '<id name="id">139999</id>').replace('<id name="id">98310</id></property>', '<id name="id">98313</id></property>');
    const newBody = body.replace("</ac:structured-macro><p>See the", "</ac:structured-macro><p>Parking is behind the warehouse.</p><p>See the");
    xml = xml.replace(current, `${historical}\n${newer}`).replace(body, `${oldBody}\n${newBody}`);
    const later = new Map(exported).set("entities.xml", Buffer.from(xml));

    const m = marker();
    const r = ok(await importConfluence({ importer: admin, files: inMemory(later), space, dryRun: false }, { store, markOutside: m.markOutside }));
    expect(r).toMatchObject({ made: 0, added: 1, versions: 1, upToDate: 4 });
    expect(m.marked).toHaveLength(1);
    const s = (await spaceNamed(org.id, "Handbook"))!;
    const vs = await versionsOf((await pagesOf(s.id)).page("confluence:NW:98310").id);
    expect(vs.map((v) => v.number)).toEqual([1, 2, 3, 4]);
    expect(vs[3]).toMatchObject({ authorIds: [], importedAuthor: "Bea Marsh" });
    expect(vs[3]!.createdAt).toEqual(new Date("2026-10-07T09:00:00Z"));
    expect(vs[3]!.markdown).toContain("Parking is behind the warehouse.");
  });
});
