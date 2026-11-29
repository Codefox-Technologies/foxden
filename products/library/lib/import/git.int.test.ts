/**
 * The markdown-folder importer with git history (Appendix A.3), against a repository made here:
 * versions per commit with author, time and commit id, renames followed, a file that moved between
 * destinations arriving with its current version only, deleted files in the trash, only `main`, files
 * through the store, the write path's flags and index, and a second run that adds only what is new.
 */
import { execFileSync } from "node:child_process";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { and, asc, eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { getDb } from "@/lib/db/client";
import { audit, links, pages, spaces, versions } from "@/lib/db/schema";
import { pageHistory } from "@/lib/pages/queries";
import { search } from "@/lib/search/query";
import { seedOrg, seedPerson, seedSpace } from "@/lib/test/shell-factories";
import { seedKind } from "@/lib/test/space-types";
import { defineSpaceType, setSpaceType, spaceTypeBy } from "@/lib/spaces/types";
import { makePdf } from "@/lib/test/pdf";
import { destinationOf, importGit, readHistory, readMap, type DestinationMap, type GitImportReport } from "./git";
import { freshStore, removeTemp, tempDir } from "./test-fixtures";
import { typeIdOf } from "@/lib/test/space-types";

const db = () => getDb();
const store = freshStore();

const MAP: DestinationMap = {
  format: "library-destination-map.v1",
  source: "testrepo",
  root: "docs",
  spaces: { team: { name: "Team", kind: "team", visibility: "org" }, secret: { name: "Secret", kind: "team", visibility: "admins" } },
  rules: [
    { path: "team/", to: "team" },
    { path: "secret/", to: "secret" },
    { path: "README.md", to: "retire" },
    { path: "clients/", to: "client" },
  ],
};

class Repo {
  constructor(readonly dir: string) {
    this.git("init", "-q", "-b", "main");
  }
  git(...args: string[]): string {
    return execFileSync("git", ["-C", this.dir, ...args], { encoding: "utf8" });
  }
  write(rel: string, data: string | Buffer): void {
    mkdirSync(path.dirname(path.join(this.dir, rel)), { recursive: true });
    writeFileSync(path.join(this.dir, rel), data);
  }
  move(from: string, to: string): void {
    mkdirSync(path.dirname(path.join(this.dir, to)), { recursive: true });
    this.git("mv", from, to);
  }
  remove(rel: string): void {
    rmSync(path.join(this.dir, rel));
  }
  commit(message: string, who: { name: string; email: string }, at: string): string {
    this.git("add", "-A");
    execFileSync("git", ["-C", this.dir, "-c", "commit.gpgsign=false", "commit", "-q", "-m", message], {
      env: { ...process.env, GIT_AUTHOR_NAME: who.name, GIT_AUTHOR_EMAIL: who.email, GIT_COMMITTER_NAME: who.name, GIT_COMMITTER_EMAIL: who.email, GIT_AUTHOR_DATE: at, GIT_COMMITTER_DATE: at },
    });
    return this.git("rev-parse", "HEAD").trim();
  }
}

/** Enough shared text that git pairs the move as a rename (50% similar). */
const BANDS = "Band A is the first band.\nBand B is the second band.\nBand C is the third band.\nBand D is the fourth band.\n\n";
const stranger = { name: "Sam Stranger", email: "sam@elsewhere.example" };

describe("the markdown-folder importer, with git history", () => {
  const repo = new Repo(tempDir());
  const c: Record<string, string> = {};
  let org: Awaited<ReturnType<typeof seedOrg>>;
  let admin: Awaited<ReturnType<typeof seedPerson>>;
  let member: Awaited<ReturnType<typeof seedPerson>>;
  let first: GitImportReport;

  beforeAll(async () => {
    org = await seedOrg();
    admin = await seedPerson(org, { role: "admin" });
    member = await seedPerson(org, { name: "Mia Member" });
    const mia = { name: "Mia M", email: member.email };
    repo.write("docs/team/a.md", "# Alpha\n\nThe first draft.\n");
    repo.write("docs/team/gone.md", "# Gone\n\nSoon deleted.\n");
    repo.write("docs/secret/s.md", `# Salaries\n\n${BANDS}Confidential at first.\n`);
    repo.write("docs/team/deck.pdf", makePdf(["Deck one"]));
    repo.write("docs/README.md", "Retired.\n");
    repo.write("outside/x.md", "Not under the root.\n");
    c.one = repo.commit("Start the docs", mia, "2026-08-01T10:00:00Z");
    repo.write("docs/team/a.md", "# Alpha\n\nThe second draft, see [[Beta]].\n");
    repo.write("docs/team/b.md", "# Beta\n\nBeta's page.\n");
    c.two = repo.commit("Second drafts", stranger, "2026-08-02T10:00:00Z");
    repo.move("docs/team/a.md", "docs/team/sub/a.md");
    repo.write("docs/team/s.md", `# Salaries\n\n${BANDS}Now public.\n`);
    repo.remove("docs/secret/s.md");
    repo.remove("docs/team/gone.md");
    c.three = repo.commit("Move things about", mia, "2026-08-03T10:00:00Z");
    repo.write("docs/team/deck.pdf", makePdf(["Deck two"]));
    repo.write("docs/team/keys.md", "The key is AKIAIOSFODNN7EXAMPLE.\n");
    c.four = repo.commit("New deck and a key", mia, "2026-08-04T10:00:00Z");
    repo.git("checkout", "-q", "-b", "feature");
    repo.write("docs/team/feature.md", "# Feature\n\nNever merged.\n");
    repo.commit("A branch", mia, "2026-08-05T10:00:00Z");
    repo.git("checkout", "-q", "main");
  });

  afterAll(removeTemp);

  it("reads each file's life from main: renames followed, a move between folders kept as one file", async () => {
    const h = await readHistory(repo.dir, "main", "docs");
    expect(h.commits).toBe(4);
    const byPath = Object.fromEntries(h.lineages.map((l) => [l.paths.join(" > "), l]));
    expect(Object.keys(byPath).sort()).toEqual(["README.md", "secret/s.md > team/s.md", "team/a.md > team/sub/a.md", "team/b.md", "team/deck.pdf", "team/gone.md", "team/keys.md"]);
    expect(byPath["team/a.md > team/sub/a.md"]!.changes.map((ch) => ch.commit.sha)).toEqual([c.one, c.two, c.three]);
    expect(byPath["team/gone.md"]!.deleted).toBe(true);
    expect(destinationOf(MAP, "team/sub/a.md")).toBe("team");
    expect(destinationOf(MAP, "elsewhere.md")).toBe("unmapped");
  });

  it("dry run: says what it would make, and writes nothing", async () => {
    const before = await db().select({ id: spaces.id }).from(spaces).where(eq(spaces.organisationId, org.id));
    const dry = await importGit({ importer: admin, repo: repo.dir, map: MAP, dryRun: true }, { store });
    if (!dry.ok) throw new Error(dry.message);
    expect(dry.destinations.team).toMatchObject({ space: { outcome: "create" }, files: 6, versions: 8, withoutHistory: 1, trashed: 1, folders: 2 });
    expect(dry.destinations.secret).toBeUndefined();
    expect(dry.notImported).toEqual({ git: 0, client: 0, fennec: 0, retire: 1, unmapped: 0 });
    expect(dry.moved).toEqual([{ path: "team/s.md", paths: ["secret/s.md", "team/s.md"], destinations: ["secret", "team"] }]);
    expect(await db().select({ id: spaces.id }).from(spaces).where(eq(spaces.organisationId, org.id))).toEqual(before);
  });

  it("imports each commit as a version with its author, time and commit id, through the write path", async () => {
    const r = await importGit({ importer: admin, repo: repo.dir, map: MAP, dryRun: false }, { store });
    if (!r.ok) throw new Error(r.message);
    first = r;
    expect(r.destinations.team).toMatchObject({ space: { outcome: "created" }, files: 6, versions: 8, withoutHistory: 1, trashed: 1, folders: 2 });
    const [team] = await db().select().from(spaces).where(and(eq(spaces.organisationId, org.id), eq(spaces.slug, "team")));
    expect(team).toMatchObject({ kind: "shared", typeId: await typeIdOf(admin.organisationId, "team"), visibility: "org", createdBy: admin.id, createdChannel: "import" });

    const all = await db().select().from(pages).where(eq(pages.spaceId, team!.id)).orderBy(asc(pages.title));
    const page = (title: string) => all.find((p) => p.title === title)!;
    expect(all.map((p) => [p.title, p.kind, !!p.trashedAt]).sort()).toEqual(
      // Titles read as words (titles.ts): a doc without a heading by its file's name, a folder by its own; a file keeps its name.
      [["Alpha", "doc", false], ["Beta", "doc", false], ["Gone", "doc", true], ["Salaries", "doc", false], ["deck.pdf", "file", false], ["Keys", "doc", false], ["Sub", "doc", false], ["Team", "doc", false]].sort(),
    );
    expect(page("Alpha").parentId).toBe(page("Sub").id);
    expect(page("Sub").parentId).toBe(page("Team").id);
    // Its folders are made as folders (0017), so one whose pages all go to the trash still opens as one.
    expect(all.filter((p) => p.madeAsFolder).map((p) => p.title).sort()).toEqual(["Sub", "Team"]);

    const alpha = await db().select().from(versions).where(eq(versions.pageId, page("Alpha").id)).orderBy(versions.number);
    // The rename (c3) changed no bytes, so it is no version.
    expect(alpha.map((v) => [v.number, v.sourceCommit, v.channel, v.authorIds, v.createdAt.toISOString()])).toEqual([
      [1, c.one, "import", [member.id], "2026-08-01T10:00:00.000Z"],
      // Sam has no account here: the version is theirs by name, marked as imported, and nobody's account.
      [2, c.two, "import", [], "2026-08-02T10:00:00.000Z"],
    ]);
    expect(alpha.map((v) => [v.importedAuthor, v.importedBy])).toEqual([
      [null, admin.id],
      ["Sam Stranger", admin.id],
    ]);
    expect(alpha[1]!.note).toBe("Second drafts (git author: Sam Stranger <sam@elsewhere.example>)");
    // "Edited by" names the author, never the importer, who is on the record and in the audit trail.
    expect((await pageHistory(db(), admin, page("Alpha").id))!.map((v) => v.authors)).toEqual([["Sam Stranger (imported)"], ["Mia Member"]]);
    const [trail] = await db().select().from(audit).where(and(eq(audit.organisationId, org.id), eq(audit.action, "import.git")));
    expect(trail).toMatchObject({ actorId: admin.id, subjectKind: "repository", subjectId: MAP.source, detail: { head: r.head, destinations: { team: { files: 6, versions: 8 } } } });
    // Each version opened with the page's title as its H1, which the page shows already: it is dropped from every one.
    expect(alpha.map((v) => v.markdown)).toEqual(["The first draft.\n", "The second draft, see [[Beta]].\n"]);
    expect(page("Alpha").createdAt.toISOString()).toBe("2026-08-01T10:00:00.000Z");

    // Moved from the secret folder: its current version only, never its confidential first.
    const salaries = await db().select().from(versions).where(eq(versions.pageId, page("Salaries").id));
    expect(salaries.map((v) => [v.sourceCommit, v.markdown])).toEqual([[c.three, `${BANDS}Now public.\n`]]);

    const deck = await db().select().from(versions).where(eq(versions.pageId, page("deck.pdf").id)).orderBy(versions.number);
    expect(deck.map((v) => [v.sourceCommit, v.fileName, v.markdown])).toEqual([[c.one, "deck.pdf", null], [c.four, "deck.pdf", null]]);
    const bytes: Buffer[] = [];
    for await (const chunk of await store.read(deck[1]!.blobHash!)) bytes.push(chunk as Buffer);
    expect(Buffer.concat(bytes).equals(makePdf(["Deck two"]))).toBe(true);

    const [keys] = await db().select().from(versions).where(eq(versions.pageId, page("Keys").id));
    expect(keys!.credentialFlagged).toBe(true);
    const [link] = await db().select().from(links).where(eq(links.fromPageId, page("Alpha").id));
    expect(link!.toPageId).toBe(page("Beta").id);
    expect((await search(db(), admin, "second draft")).hits.map((h) => h.id)).toEqual([page("Alpha").id]);

    const feature = await db().select().from(pages).where(and(eq(pages.organisationId, org.id), eq(pages.title, "Feature")));
    expect(feature).toEqual([]);
  });

  it("a second run adds only what is new", async () => {
    const again = await importGit({ importer: admin, repo: repo.dir, map: MAP, dryRun: false }, { store });
    expect(again).toMatchObject({ ok: true, destinations: { team: { files: 0, versions: 0, upToDate: 6, folders: 0 } } });
    repo.write("docs/team/b.md", "# Beta\n\nBeta, revised.\n");
    const five = repo.commit("Revise Beta", stranger, "2026-08-06T10:00:00Z");
    const dry = await importGit({ importer: admin, repo: repo.dir, map: MAP, dryRun: true }, { store });
    expect(dry).toMatchObject({ ok: true, destinations: { team: { files: 1, versions: 1, upToDate: 5 } } });
    await importGit({ importer: admin, repo: repo.dir, map: MAP, dryRun: false }, { store });
    const [beta] = await db().select({ id: pages.id }).from(pages).where(and(eq(pages.organisationId, org.id), eq(pages.title, "Beta")));
    const vs = await db().select({ c: versions.sourceCommit }).from(versions).where(eq(versions.pageId, beta!.id)).orderBy(versions.number);
    expect(vs.map((v) => v.c)).toEqual([c.two, five]);
    expect(first.head).toBe(c.four);
  });

  it("only a manager imports, and never into a space they cannot edit", async () => {
    expect(await importGit({ importer: member, repo: repo.dir, map: MAP, dryRun: true }, { store })).toMatchObject({ ok: false, reason: "forbidden" });
    const other = await seedOrg();
    const otherAdmin = await seedPerson(other, { role: "admin" });
    // A private space called "team" the admin is not in: private shuts admins out (§8.2).
    await db().insert(spaces).values({ id: `spc_${Date.now().toString(36).padStart(16, "0").slice(-16)}`, organisationId: other.id, ...(await seedKind(other.id, "team")), slug: "team", name: "Team", visibility: "private", createdChannel: "editor" });
    const r = await importGit({ importer: otherAdmin, repo: repo.dir, map: MAP, dryRun: false }, { store });
    if (!r.ok) throw new Error(r.message);
    expect(r.destinations.team).toMatchObject({ space: { outcome: "refused" }, files: 0, versions: 0 });
    expect(await db().select({ id: pages.id }).from(pages).where(eq(pages.organisationId, other.id))).toEqual([]);
    // An existing space they can edit is used, not duplicated.
    const third = await seedOrg();
    const thirdAdmin = await seedPerson(third, { role: "admin" });
    const editable = await seedSpace(third, { visibility: "org", members: [[thirdAdmin.id, "edit"]], name: "Team" });
    await db().update(spaces).set({ slug: "team" }).where(eq(spaces.id, editable.id));
    const used = await importGit({ importer: thirdAdmin, repo: repo.dir, map: MAP, dryRun: false }, { store });
    expect(used).toMatchObject({ ok: true, destinations: { team: { space: { outcome: "existing" }, files: 6 } } });
  });
});

describe("docs in one folder that would read alike", () => {
  it("take their file names, and keep their own headings", async () => {
    const repo = new Repo(tempDir());
    const org = await seedOrg();
    const admin = await seedPerson(org, { role: "admin" });
    const edition = (n: string) => `---\ntitle: Sales newsletter\n---\n\n# Summary\n\nEdition ${n}.\n`;
    repo.write("docs/team/news/2026-08-21-news.md", edition("one"));
    repo.write("docs/team/news/2026-08-22-news.md", edition("two"));
    repo.write("docs/team/news/plan.md", "# Plan\n\nThe plan.\n");
    repo.write("docs/team/elsewhere.md", edition("elsewhere"));
    repo.commit("The news", stranger, "2026-08-01T10:00:00Z");
    const r = await importGit({ importer: admin, repo: repo.dir, map: MAP, dryRun: false }, { store });
    if (!r.ok) throw new Error(r.message);
    const all = await db().select({ id: pages.id, title: pages.title }).from(pages).where(eq(pages.organisationId, org.id));
    // The one in another folder has no sibling like it, so it keeps its frontmatter title.
    expect(all.map((p) => p.title).sort()).toEqual(["2026-08-21 News", "2026-08-22 News", "News", "Plan", "Sales newsletter", "Team"].sort());
    const one = all.find((p) => p.title === "2026-08-21 News")!;
    const [v] = await db().select({ markdown: versions.markdown }).from(versions).where(eq(versions.pageId, one.id));
    expect(v!.markdown).toBe(edition("one"));
    const plan = all.find((p) => p.title === "Plan")!;
    const [pv] = await db().select({ markdown: versions.markdown }).from(versions).where(eq(versions.pageId, plan.id));
    expect(pv!.markdown).toBe("The plan.\n");
  });
});

/** `readMap` on a map written to a file, as the script reads one. */
async function readMapFrom(map: unknown) {
  const file = path.join(tempDir(), "map.json");
  writeFileSync(file, JSON.stringify(map));
  return readMap(file);
}

describe("paths routed to client spaces by the map", () => {
  const CLIENTS: DestinationMap = {
    format: "library-destination-map.v1",
    source: "clientrepo",
    root: "sales",
    spaces: {
      sales: { name: "Sales", kind: "team", visibility: "org" },
      "lakeside-university": { name: "Lakeside University", kind: "client", visibility: "org" },
      fernhill: { name: "Fernhill", kind: "client", visibility: "org" },
    },
    rules: [
      { path: "assets/", to: "sales" },
      { path: "assets/brochures/lakeside-build.html", to: "lakeside-university" },
      { path: "assets/brochures/pdf/lakeside-build.pdf", to: "lakeside-university" },
      { path: "assets/fernhill-engagement-brief.md", to: "fernhill" },
    ],
  };

  it("reuses a client space by its name, makes one unlinked to Fennec when there is none, and keeps house material in its team space", async () => {
    const repo = new Repo(tempDir());
    const org = await seedOrg();
    const admin = await seedPerson(org, { role: "admin" });
    // As the client-plan import makes one: after its Fennec company, linked to it.
    const lakeside = await seedSpace(org, { kind: "client", visibility: "org", name: "lakeside  UNIVERSITY", members: [[admin.id, "manage"]] });
    await db().update(spaces).set({ linkedRecordId: "cmp_lakeside" }).where(eq(spaces.id, lakeside.id));
    repo.write("sales/assets/brochures/lakeside-build.html", "<!doctype html><title>Lakeside</title>\n");
    repo.write("sales/assets/brochures/pdf/lakeside-build.pdf", makePdf(["Lakeside build"]));
    // House material that is not a client's (an SVG: a stylesheet would be left out by the default skip list, H8).
    repo.write("sales/assets/brochures/brochure.svg", "<svg xmlns='http://www.w3.org/2000/svg'/>\n");
    repo.write("sales/assets/fernhill-engagement-brief.md", "# Fernhill\n\nWhat we build for them.\n");
    repo.commit("Brochures", stranger, "2026-08-01T10:00:00Z");

    const r = await importGit({ importer: admin, repo: repo.dir, map: CLIENTS, dryRun: false }, { store });
    if (!r.ok) throw new Error(r.message);
    expect(r.destinations["lakeside-university"]).toMatchObject({ space: { outcome: "existing", slug: lakeside.slug }, files: 2 });
    expect(r.destinations.fernhill).toMatchObject({ space: { outcome: "created" }, files: 1 });
    const where = async (spaceId: string) => (await db().select({ title: pages.title }).from(pages).where(eq(pages.spaceId, spaceId))).map((p) => p.title).sort();
    expect(await where(lakeside.id)).toContain("lakeside-build.pdf");
    const [fernhill] = await db().select().from(spaces).where(and(eq(spaces.organisationId, org.id), eq(spaces.name, "Fernhill")));
    expect(fernhill).toMatchObject({ kind: "shared", typeId: await typeIdOf(org.id, "client"), visibility: "org", linkedRecordId: null, createdChannel: "import" });
    expect(await where(fernhill!.id)).toContain("Fernhill");
    const [sales] = await db().select().from(spaces).where(and(eq(spaces.organisationId, org.id), eq(spaces.name, "Sales")));
    expect(await where(sales!.id)).toContain("brochure.svg");
    expect((await db().select({ id: spaces.id }).from(spaces).where(and(eq(spaces.organisationId, org.id), eq(spaces.typeId, (await spaceTypeBy(db(), org.id, { legacyKind: "client" }))!.id)))).length).toBe(2);
  });

  it("routes by a type's key as well as a legacy kind (0043): one party's spaces are found by name in that type, and a type not here is refused", async () => {
    const repo = new Repo(tempDir());
    const org = await seedOrg();
    const admin = await seedPerson(org, { role: "admin" });
    await defineSpaceType(db(), admin, { singular: "Matter", plural: "Matters", forOneParty: true, look: "face" });
    const held = await seedSpace(org, { kind: "team", visibility: "org", name: "fernhill", members: [[admin.id, "manage"]] });
    await setSpaceType(db(), admin, held.id, "matters");
    repo.write("sales/assets/fernhill-engagement-brief.md", "# Fernhill\n\nWhat we build for them.\n");
    repo.write("sales/assets/plan.md", "# Plan\n");
    repo.commit("Matters", stranger, "2026-08-01T10:00:00Z");
    const map: DestinationMap = {
      ...CLIENTS,
      spaces: { sales: { name: "Sales", type: "team", visibility: "org" }, fernhill: { name: "Fernhill", type: "matters", visibility: "org" }, gone: { name: "Gone", type: "departments", visibility: "org" } },
      rules: [{ path: "assets/", to: "sales" }, { path: "assets/fernhill-engagement-brief.md", to: "fernhill" }, { path: "assets/plan.md", to: "gone" }],
    };
    const r = await importGit({ importer: admin, repo: repo.dir, map, dryRun: false }, { store });
    if (!r.ok) throw new Error(r.message);
    expect(r.destinations.fernhill).toMatchObject({ space: { outcome: "existing", slug: held.slug }, files: 1 });
    expect(r.destinations.gone!.space).toMatchObject({ outcome: "refused", note: expect.stringMatching(/There is no space type departments here/) });
    await expect(readMapFrom({ ...CLIENTS, spaces: { sales: { name: "Sales", visibility: "org" } } })).rejects.toThrow(/names its type/);
  });

  it("refuses a name two client spaces share, and never moves a page the map now sends elsewhere", async () => {
    const repo = new Repo(tempDir());
    const org = await seedOrg();
    const admin = await seedPerson(org, { role: "admin" });
    repo.write("sales/assets/fernhill-engagement-brief.md", "# Fernhill\n\nFirst.\n");
    repo.write("sales/assets/brochures/lakeside-build.html", "<!doctype html><title>Lakeside</title>\n");
    repo.commit("First", stranger, "2026-08-01T10:00:00Z");
    // A first run sent everything to Sales.
    const before: DestinationMap = { ...CLIENTS, rules: [{ path: "assets/", to: "sales" }] };
    expect(await importGit({ importer: admin, repo: repo.dir, map: before, dryRun: false }, { store })).toMatchObject({ ok: true });
    await seedSpace(org, { kind: "client", visibility: "org", name: "Lakeside University", members: [[admin.id, "manage"]] });
    await seedSpace(org, { kind: "client", visibility: "org", name: "Lakeside-University", members: [[admin.id, "manage"]] });
    repo.write("sales/assets/fernhill-engagement-brief.md", "# Fernhill\n\nSecond.\n");
    repo.commit("Second", stranger, "2026-08-02T10:00:00Z");

    const r = await importGit({ importer: admin, repo: repo.dir, map: CLIENTS, dryRun: false }, { store });
    if (!r.ok) throw new Error(r.message);
    expect(r.destinations["lakeside-university"]!.space).toMatchObject({ outcome: "refused", note: "2 spaces in Clients are named Lakeside University: nothing is imported until one is renamed." });
    expect(r.skipped).toContainEqual({ path: "assets/fernhill-engagement-brief.md", reason: "Its page is in another space than the map now sends it to (Fernhill): move it there from its page, then import again." });
    const [page] = await db().select().from(pages).where(and(eq(pages.organisationId, org.id), eq(pages.title, "Fernhill")));
    expect((await db().select().from(versions).where(eq(versions.pageId, page!.id))).length).toBe(1);
  });
});
