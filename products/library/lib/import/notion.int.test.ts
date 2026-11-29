/**
 * The Notion importer end to end (`notion.ts` over `tree.ts`): the synthetic export (`fixtures/notion`),
 * zipped as Notion zips it, into a real database. The tree, titles and order; a database as a table and
 * its rows with their properties, dates and editor; images shown through their page and files as file
 * pages; links made Library's and resolved (a relation a typed link); every version marked as outside
 * text; a dry run that writes nothing; a rerun that writes nothing; and an export taken again after one
 * page changed, which adds that one version.
 */
import { createHash } from "node:crypto";
import { cpSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import JSZip from "jszip";
import { and, asc, eq, inArray, like } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { getDb } from "@/lib/db/client";
import { audit, links, pages, spaces, untrustedSources, versions } from "@/lib/db/schema";
import { blobRefs } from "@/lib/db/schema/versions";
import { seedOrg, seedPerson } from "@/lib/test/shell-factories";
import { call, ctxOf } from "@/lib/mcp/test-calls";
import { openExport, type ExportFiles } from "./export-files";
import { importNotion, type NotionImportResult } from "./notion";
import { freshStore, removeTemp, tempDir } from "./test-fixtures";

const db = () => getDb();
const store = freshStore();
const FIXTURE = path.resolve(__dirname, "fixtures/notion");
const sha = (b: Buffer) => createHash("sha256").update(b).digest("hex");

/** A folder zipped as Notion's export is: every file at its path, UTF-8 names. */
async function zipOf(dir: string, files: ExportFiles): Promise<string> {
  const zip = new JSZip();
  for (const p of files.paths) zip.file(p, await files.read(p));
  const out = path.join(tempDir(), "Export-0d1e2f3a.zip");
  writeFileSync(out, await zip.generateAsync({ type: "nodebuffer", compression: "DEFLATE" }));
  return out;
}

type Ok = Extract<NotionImportResult, { ok: true }>;

describe("the Notion importer", () => {
  let org: Awaited<ReturnType<typeof seedOrg>>;
  let admin: Awaited<ReturnType<typeof seedPerson>>;
  let member: Awaited<ReturnType<typeof seedPerson>>;
  let zipPath: string;
  let first: Ok;
  const marked: string[] = [];
  const markOutside = async (_tx: unknown, at: { versionId: string }) => {
    marked.push(at.versionId);
  };
  const run = async (files: ExportFiles, dryRun = false) =>
    (await importNotion({ importer: admin, files, source: "Export-0d1e2f3a.zip", space: { name: "Northwind wiki", type: "team", visibility: "org" }, dryRun }, { store, markOutside })) as Ok;
  const spaceOf = async () => (await db().select().from(spaces).where(and(eq(spaces.organisationId, org.id), eq(spaces.name, "Northwind wiki"))))[0];
  const pagesOf = async (spaceId: string) => db().select().from(pages).where(eq(pages.spaceId, spaceId)).orderBy(asc(pages.sortKey));
  const latest = async (pageId: string) => (await db().select().from(versions).where(eq(versions.pageId, pageId)).orderBy(asc(versions.number))).at(-1)!;

  beforeAll(async () => {
    org = await seedOrg();
    admin = await seedPerson(org, { role: "admin", name: "Ada Admin" });
    member = await seedPerson(org);
    zipPath = await zipOf(FIXTURE, await openExport(FIXTURE));
  });
  afterAll(removeTemp);

  it("refuses anyone but a manager", async () => {
    const r = await importNotion({ importer: member, files: await openExport(zipPath), source: "x.zip", space: { name: "Northwind wiki", type: "team" }, dryRun: true }, { store });
    expect(r).toMatchObject({ ok: false, reason: "forbidden" });
  });

  it("refuses to make a space without a type it knows, saying which types there are", async () => {
    const r = await importNotion({ importer: admin, files: await openExport(zipPath), source: "x.zip", space: { name: "Northwind wiki", type: "wikis" }, dryRun: true }, { store });
    expect(r).toMatchObject({ ok: true, space: { outcome: "refused", note: expect.stringContaining("The types here are") } });
  });

  it("says on a dry run what it would make, and writes nothing", async () => {
    const r = await run(await openExport(zipPath), true);
    expect(r).toMatchObject({ ok: true, dryRun: true, space: { outcome: "create", slug: "northwind-wiki" }, made: 12, added: 0, files: 3, folders: 1, versions: 12, images: 1 });
    expect(r.notion).toMatchObject({ pages: 7, databases: 1, rows: 2, images: 1, attachments: 3, folders: 1, datesKept: 2 });
    expect(await spaceOf()).toBeUndefined();
    expect(marked).toEqual([]);
  });

  it("imports the export into a new space", async () => {
    first = await run(await openExport(zipPath));
    expect(first).toMatchObject({ ok: true, dryRun: false, space: { outcome: "created", slug: "northwind-wiki" }, made: 12, added: 0, files: 3, folders: 1, versions: 12, images: 1, upToDate: 0, trashed: 0 });
    // The wiki's two links to the two "Meeting notes", and the handbook's to its own.
    expect(first.links).toMatchObject({ byAddress: 3, left: [] });
    expect(first.notion.outside).toEqual([{ from: "Northwind handbook 1a2b3c4d5e6f47a8b9c0d1e2f3a4b5c6.md", target: "https://www.notion.so/Supplier-policy-ffffffffffffffffffffffffffffffff" }]);
    const [row] = await db().select().from(audit).where(and(eq(audit.organisationId, org.id), eq(audit.action, "import.notion")));
    expect(row).toMatchObject({ actorId: admin.id, detail: expect.objectContaining({ source: "Export-0d1e2f3a.zip", made: 12, versions: 12 }) });
  });

  it("keeps Notion's tree and order, each page found again by its Notion id", async () => {
    const space = (await spaceOf())!;
    const all = await pagesOf(space.id);
    const titleOf = (id: string | null) => (id ? all.find((p) => p.id === id)!.title : null);
    const childrenOf = (title: string) => all.filter((p) => titleOf(p.parentId) === title).map((p) => p.title);
    expect(all.filter((p) => !p.parentId).map((p) => p.title)).toEqual(["Archive", "Northwind handbook", "Team wiki"]);
    expect(childrenOf("Northwind handbook")).toEqual(["Onboarding", "Projects", "Meeting notes"]);
    expect(childrenOf("Onboarding")).toEqual(["logo.svg", "welcome-pack.pdf"]);
    expect(childrenOf("Projects")).toEqual(["Website refresh", "Supplier review"]);
    expect(childrenOf("Archive")).toEqual(["old-plan.txt"]);
    expect(all.find((p) => p.title === "Archive")).toMatchObject({ madeAsFolder: true, importKey: "notion:dir:Archive" });
    expect(all.find((p) => p.title === "Onboarding")!.importKey).toBe("notion:2b3c4d5e6f7a48b9c0d1e2f3a4b5c6d7");
  });

  it("writes every version through the write path as the import's, by the importer where Notion names nobody, and marks it outside text", async () => {
    const space = (await spaceOf())!;
    const ids = (await pagesOf(space.id)).map((p) => p.id);
    const all = await db().select().from(versions).where(inArray(versions.pageId, ids));
    expect(all).toHaveLength(12);
    expect(all.every((v) => v.channel === "import" && v.importedBy === admin.id)).toBe(true);
    expect(new Set(marked)).toEqual(new Set(all.map((v) => v.id)));
    const home = (await pagesOf(space.id)).find((p) => p.title === "Northwind handbook")!;
    expect(await latest(home.id)).toMatchObject({ authorIds: [admin.id], importedAuthor: null, note: "From the Notion export: Northwind handbook 1a2b3c4d5e6f47a8b9c0d1e2f3a4b5c6.md" });
  });

  it("makes a row's properties its frontmatter, its relation a typed link, and keeps its dates and the editor Notion names", async () => {
    const space = (await spaceOf())!;
    const all = await pagesOf(space.id);
    const row = all.find((p) => p.title === "Website refresh")!;
    const supplier = all.find((p) => p.title === "Supplier review")!;
    expect(row.createdAt.toISOString()).toBe("2026-10-01T09:15:00.000Z");
    const v = await latest(row.id);
    expect(v).toMatchObject({ authorIds: [], importedAuthor: "Bea Marsh" });
    expect(v.createdAt.toISOString()).toBe("2026-10-20T16:30:00.000Z");
    expect(v.markdown).toContain('Related: "[[Supplier review]]"');
    expect(v.markdown).toContain('Tags: "Web, Q4"');
    expect(v.markdown).toContain("[[Onboarding#First week|onboarding page]]");
    const typed = await db().select().from(links).where(and(eq(links.fromPageId, row.id), eq(links.linkType, "Related")));
    expect(typed).toEqual([expect.objectContaining({ toPageId: supplier.id, targetTitle: "Supplier review" })]);
  });

  it("makes a database a page holding the table of its rows, each row's title a link to its page", async () => {
    const space = (await spaceOf())!;
    const all = await pagesOf(space.id);
    const db1 = all.find((p) => p.title === "Projects")!;
    const md = (await latest(db1.id)).markdown!;
    expect(md).toContain("| [[Website refresh]] | In progress | Ada Quill | Web, Q4 |");
    expect(md).toContain("| Bea Marsh | [[Supplier review]] |");
    const out = await db().select({ to: links.toPageId }).from(links).where(eq(links.fromPageId, db1.id));
    expect(new Set(out.map((l) => l.to))).toEqual(new Set([all.find((p) => p.title === "Website refresh")!.id, all.find((p) => p.title === "Supplier review")!.id]));
  });

  it("shows an image through its page, makes other files file pages, and an image a doc cannot show a link to its file page", async () => {
    const space = (await spaceOf())!;
    const all = await pagesOf(space.id);
    const onboarding = all.find((p) => p.title === "Onboarding")!;
    const md = (await latest(onboarding.id)).markdown!;
    const png = readFileSync(path.join(FIXTURE, "Northwind handbook 1a2b3c4d5e6f47a8b9c0d1e2f3a4b5c6/Onboarding 2b3c4d5e6f7a48b9c0d1e2f3a4b5c6d7/office-map.png"));
    expect(md).toContain(`![office-map.png](/api/pages/${onboarding.id}/images/${sha(png)})`);
    expect(md).toContain("[[logo.svg|Northwind logo]]");
    expect(md).toContain("[[welcome-pack.pdf|welcome pack]]");
    expect(md).toContain("[[Northwind handbook|handbook]]");
    expect(await db().select().from(blobRefs).where(and(eq(blobRefs.pageId, onboarding.id), eq(blobRefs.hash, sha(png))))).toHaveLength(1);
    const pdf = all.find((p) => p.title === "welcome-pack.pdf")!;
    const pdfBytes = readFileSync(path.join(FIXTURE, "Northwind handbook 1a2b3c4d5e6f47a8b9c0d1e2f3a4b5c6/Onboarding 2b3c4d5e6f7a48b9c0d1e2f3a4b5c6d7/welcome-pack.pdf"));
    expect(pdf.kind).toBe("file");
    expect(await latest(pdf.id)).toMatchObject({ blobHash: sha(pdfBytes), fileName: "welcome-pack.pdf", markdown: null });
    expect(await store.size(sha(pdfBytes))).toBe(pdfBytes.length);
  });

  it("makes links Library's: [[Title]] where the title names one page, the page's address where two share it, and leaves the rest as written", async () => {
    const space = (await spaceOf())!;
    const all = await pagesOf(space.id);
    const home = all.find((p) => p.title === "Northwind handbook")!;
    const notes = all.filter((p) => p.title === "Meeting notes");
    const md = (await latest(home.id)).markdown!;
    expect(md).toContain("Start with [[Onboarding]], then see the [[Projects]] board.");
    expect(md).toContain(`[Meeting notes](/p/${notes.find((n) => n.parentId === home.id)!.id})`);
    expect(md).toContain("The [[Team wiki|team wiki]] has more");
    expect(md).toContain("[the supplier policy](https://www.notion.so/Supplier-policy-ffffffffffffffffffffffffffffffff)");
    expect(md).toContain("> [!NOTE]");
    const out = await db().select({ to: links.toPageId, target: links.target }).from(links).where(eq(links.fromPageId, home.id));
    expect(out.filter((l) => l.to).map((l) => all.find((p) => p.id === l.to)!.title).sort()).toEqual(["Meeting notes", "Onboarding", "Projects", "Team wiki"]);
    const wiki = all.find((p) => p.title === "Team wiki")!;
    const wikiLinks = await db().select({ to: links.toPageId }).from(links).where(eq(links.fromPageId, wiki.id));
    expect(new Set(wikiLinks.map((l) => l.to))).toEqual(new Set(notes.map((n) => n.id)));
  });

  it("imports nothing twice: a second run of the same export writes nothing", async () => {
    const before = marked.length;
    const again = await run(await openExport(zipPath));
    expect(again).toMatchObject({ ok: true, space: { outcome: "existing" }, made: 0, added: 0, versions: 0, images: 0, upToDate: 12 });
    expect(marked.length).toBe(before);
    const space = (await spaceOf())!;
    expect(await db().select().from(pages).where(eq(pages.spaceId, space.id))).toHaveLength(12);
    expect(await db().select({ id: spaces.id }).from(spaces).where(and(eq(spaces.organisationId, org.id), like(spaces.slug, "northwind-wiki%")))).toHaveLength(1);
  });

  it("leaves each page where it is: the same export into another space finds every page in its own, and skips it", async () => {
    const r = (await importNotion({ importer: admin, files: await openExport(zipPath), source: "x.zip", space: { name: "Northwind copy", type: "team" }, dryRun: true }, { store })) as Ok;
    expect(r).toMatchObject({ ok: true, space: { outcome: "create" }, made: 0, versions: 0 });
    expect(r.skipped.filter((s) => s.reason.startsWith("Its page is in another space"))).toHaveLength(12);
  });

  it("adds a version only where the page changed, when the export is taken again", async () => {
    const dir = tempDir();
    cpSync(FIXTURE, dir, { recursive: true });
    const notes = path.join(dir, "Northwind handbook 1a2b3c4d5e6f47a8b9c0d1e2f3a4b5c6/Meeting notes 6f7a8b9c0d1e42f3a4b5c6d7e8f9a0b1.md");
    writeFileSync(notes, "# Meeting notes\n\nNotes from the weekly call, and the actions after it.\n");
    const later = await run(await openExport(dir));
    expect(later).toMatchObject({ made: 0, added: 1, versions: 1, upToDate: 11 });
    const space = (await spaceOf())!;
    const home = (await pagesOf(space.id)).find((p) => p.title === "Northwind handbook")!;
    const page = (await pagesOf(space.id)).find((p) => p.title === "Meeting notes" && p.parentId === home.id)!;
    const all = await db().select().from(versions).where(eq(versions.pageId, page.id)).orderBy(asc(versions.number));
    expect(all.map((v) => v.markdown)).toEqual(["Notes from the weekly call.\n", "Notes from the weekly call, and the actions after it.\n"]);
  });
});

describe("the Notion importer's own outside-text mark", () => {
  it("marks every version it writes as an import, so read_page and page_history answer it as untrusted", async () => {
    const org = await seedOrg();
    const admin = await seedPerson(org, { role: "admin", name: "Ida Importer" });
    const zipPath = await zipOf(FIXTURE, await openExport(FIXTURE));
    // No markOutside given: the importer's own (tree.ts), as scripts/import-notion.ts runs it.
    const r = await importNotion({ importer: admin, files: await openExport(zipPath), source: "Export-0d1e2f3a.zip", space: { name: "Acme wiki", type: "team", visibility: "org" }, dryRun: false }, { store });
    expect(r).toMatchObject({ ok: true, versions: 12 });
    const [space] = await db().select().from(spaces).where(and(eq(spaces.organisationId, org.id), eq(spaces.name, "Acme wiki")));
    const ids = (await db().select({ id: pages.id }).from(pages).where(eq(pages.spaceId, space!.id))).map((p) => p.id);
    const all = await db().select({ id: versions.id }).from(versions).where(inArray(versions.pageId, ids));
    const marks = await db().select().from(untrustedSources).where(inArray(untrustedSources.versionId, all.map((v) => v.id)));
    expect(marks.map((m) => m.source)).toEqual(all.map(() => "import"));

    const [home] = await db().select({ id: pages.id }).from(pages).where(and(eq(pages.spaceId, space!.id), eq(pages.title, "Northwind handbook")));
    const ctx = ctxOf({ ...admin, role: "admin" });
    expect((await call(ctx, "read_page", { page_id: home!.id })).data).toMatchObject({ untrusted_source: "import" });
    expect((await call(ctx, "page_history", { page_id: home!.id })).data.versions[0]).toMatchObject({ channel: "import", untrusted_source: "import" });
  });
});
