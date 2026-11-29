/**
 * Phase 1's acceptance for mirrored spaces (§5.7, §18: "foxden's docs are mirrored and a push shows
 * up within a minute"), against a bare repository in a temp directory: a mirror set up, a push that
 * edits a mirrored file, adds one and deletes one, shown through the webhook at once and through the
 * poll within its interval; versions with their author and commit id, the deleted file in the trash,
 * renames followed, and runs that are idempotent and safe from two processes at once.
 */
import { and, asc, eq, inArray, isNull, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { POST as webhook } from "@/app/api/mirrors/[spaceId]/github/route";
import { getDb } from "@/lib/db/client";
import * as schema from "@/lib/db/schema";
import { jobOutbox, mirrorFiles, mirrors, pages, versions } from "@/lib/db/schema";
import { createExtractor } from "@/lib/files/extractor";
import { makePdf } from "@/lib/test/pdf";
import { seedOrg, seedPerson } from "@/lib/test/shell-factories";
import { search } from "@/lib/search/query";
import { MIRROR_JOB, mirrorOutbox } from "./jobs";
import { runMirror } from "./run";
import { createMirrorScheduler } from "./scheduler";
import { mirrorDeps, mirroredSpace, mirrorNow, removeTemp, Upstream, webhookSecret } from "./test-fixtures";
import { signDelivery } from "./webhook";

const db = () => getDb();
const stranger = { name: "Sam Stranger", email: "sam@elsewhere.example" };

describe("a mirrored space follows its repository", () => {
  const up = new Upstream();
  const deps = mirrorDeps();
  const c: Record<string, string> = {};
  let admin: Awaited<ReturnType<typeof seedPerson>>;
  let mia: { name: string; email: string };
  let miaId: string;
  let space: { id: string; slug: string };
  /** `mirror_files` as the first run left it, at the second commit. */
  let filesAtTwo: Array<typeof mirrorFiles.$inferSelect>;

  const pagesNow = () => db().select().from(pages).where(eq(pages.spaceId, space.id)).orderBy(asc(pages.title));
  const pageTitled = async (title: string) => (await pagesNow()).find((p) => p.title === title);
  const versionsOf = (pageId: string) => db().select().from(versions).where(eq(versions.pageId, pageId)).orderBy(asc(versions.number));
  const mirror = async () => (await db().select().from(mirrors).where(eq(mirrors.spaceId, space.id)))[0]!;

  beforeAll(async () => {
    const org = await seedOrg();
    admin = await seedPerson(org, { role: "admin" });
    const member = await seedPerson(org, { name: "Mia Member" });
    miaId = member.id;
    mia = { name: "Mia M", email: member.email };
    up.write("README.md", "# The handbook\n\nStart here.\n");
    up.write("docs/a.md", "# Alpha\n\nThe first draft.\n");
    up.write("docs/gone.md", "# Gone\n\nSoon deleted.\n");
    up.write("docs/sub/old.md", "Written without a heading, so its title is its file's name.\n");
    up.write("docs/deck.pdf", makePdf(["Deck one"]));
    up.write("notes/private.md", "# Private\n\nNot a mirrored path.\n");
    c.one = up.push("Start the docs", mia, "2026-08-01T10:00:00Z");
    up.write("docs/a.md", "# Alpha\n\nThe second draft, see [[The handbook]].\n");
    c.two = up.push("Second draft", stranger, "2026-08-02T10:00:00Z");
    space = await mirroredSpace(admin, up.bare, ["README.md", "docs/**"], { visibility: "org" });
  });

  afterAll(removeTemp);

  it("the first run brings each mirrored file with every commit that changed it", async () => {
    const r = await mirrorNow(space.id, deps);
    expect(r).toMatchObject({ outcome: "mirrored", head: c.two, since: null, counts: { files: 5, versions: 6, folders: 2 } });
    expect((await pagesNow()).map((p) => `${p.title} ${p.kind} ${p.trashedAt ? "trashed" : "live"}`).sort()).toEqual(
      ["Alpha doc live", "deck.pdf file live", "docs doc live", "Gone doc live", "old doc live", "sub doc live", "The handbook doc live"].sort(),
    );
    const alpha = (await pageTitled("Alpha"))!;
    expect((await versionsOf(alpha.id)).map((v) => [v.number, v.sourceCommit, v.authorIds, v.channel, v.createdAt.toISOString()])).toEqual([
      [1, c.one, [miaId], "import", "2026-08-01T10:00:00.000Z"],
      // Sam has no account here: the version is theirs by name, and the admin who set the mirror up is on its record.
      [2, c.two, [], "import", "2026-08-02T10:00:00.000Z"],
    ]);
    expect((await versionsOf(alpha.id)).map((v) => [v.importedAuthor, v.importedBy])).toEqual([
      [null, admin.id],
      ["Sam Stranger", admin.id],
    ]);
    expect((await versionsOf(alpha.id))[1]!.note).toBe("Second draft (git author: Sam Stranger <sam@elsewhere.example>)");
    expect(alpha.parentId).toBe((await pageTitled("docs"))!.id);
    const files = await db().select({ path: mirrorFiles.path }).from(mirrorFiles).where(eq(mirrorFiles.spaceId, space.id));
    // Sorted here: the database's order of text follows its collation, which puts README before docs on one server and after on another.
    expect(files.map((f) => f.path).sort()).toEqual(["README.md", "docs/a.md", "docs/deck.pdf", "docs/gone.md", "docs/sub/old.md"]);
    expect((await mirror()).lastCommit).toBe(c.two);
    filesAtTwo = await db().select().from(mirrorFiles).where(eq(mirrorFiles.spaceId, space.id));
    // Searchable and linked like any page.
    expect((await search(db(), admin, "second draft")).hits.map((h) => h.id)).toEqual([alpha.id]);
    expect(await mirrorNow(space.id, deps)).toMatchObject({ outcome: "up-to-date", counts: { files: 0, versions: 0 } });
  });

  it("a push that edits, adds and deletes shows up through the webhook at once", async () => {
    up.write("docs/a.md", "# Alpha\n\nThe third draft.\n");
    up.write("docs/new.md", "# Newcomer\n\nJust arrived.\n");
    up.remove("docs/gone.md");
    c.three = up.push("Edit, add and delete", mia, "2026-08-03T10:00:00Z");

    const body = JSON.stringify({ ref: "refs/heads/main", after: c.three });
    const res = await webhook(
      new Request(`http://localhost/api/mirrors/${space.id}/github`, {
        method: "POST",
        headers: { "x-github-event": "push", "x-github-delivery": `d-${c.three}`, "x-hub-signature-256": signDelivery(await webhookSecret(space.id), body), "content-type": "application/json" },
        body,
      }),
      { params: Promise.resolve({ spaceId: space.id }) },
    );
    expect(res.status).toBe(202);

    // What the extractor does with it: lease the run, and run it.
    const extractor = createExtractor(db(), deps.store, { concurrency: 1, retentionDays: 35, mirrors: createMirrorScheduler(db(), deps) });
    const jobs = await mirrorOutbox.leaseJobs(db(), "test-worker", 50, undefined, [MIRROR_JOB]);
    expect(jobs.some((j) => j.payload.spaceId === space.id)).toBe(true);
    const started = Date.now();
    await extractor.processBatch(db(), jobs);
    expect(Date.now() - started).toBeLessThan(10_000);

    expect((await mirror()).lastCommit).toBe(c.three);
    const alpha = (await pageTitled("Alpha"))!;
    expect((await versionsOf(alpha.id)).map((v) => [v.number, v.sourceCommit, v.authorIds, v.markdown])).toContainEqual([3, c.three, [miaId], "# Alpha\n\nThe third draft.\n"]);
    const newcomer = (await pageTitled("Newcomer"))!;
    expect((await versionsOf(newcomer.id)).map((v) => [v.sourceCommit, v.authorIds])).toEqual([[c.three, [miaId]]]);
    // The deleted file is in the trash, its history kept.
    const gone = (await pageTitled("Gone"))!;
    expect(gone.trashedAt).not.toBeNull();
    expect((await versionsOf(gone.id)).map((v) => v.sourceCommit)).toEqual([c.one]);
    const files = await db().select({ path: mirrorFiles.path }).from(mirrorFiles).where(eq(mirrorFiles.spaceId, space.id));
    // Sorted here: the database's order of text follows its collation, which puts README before docs on one server and after on another.
    expect(files.map((f) => f.path).sort()).toEqual(["README.md", "docs/a.md", "docs/deck.pdf", "docs/new.md", "docs/sub/old.md"]);
  });

  it("a push shows up through the poll within its interval, renames followed", async () => {
    const pollMs = 400;
    up.move("docs/sub/old.md", "docs/moved/renamed.md");
    up.write("README.md", "# The handbook\n\nStart here, then read the docs.\n");
    c.four = up.push("Move a doc and revise the readme", mia, "2026-08-04T10:00:00Z");
    const old = (await pageTitled("old"))!;
    // The jobs other test files left read stores long gone: set aside, so this loop runs this file's mirror alone.
    await db().update(jobOutbox).set({ status: "done", doneAt: new Date() }).where(inArray(jobOutbox.status, ["pending", "failed"]));

    const extractor = createExtractor(db(), deps.store, { concurrency: 1, retentionDays: 35, sweepEveryMs: Number.POSITIVE_INFINITY, pollMs: 50, mirrorPollMs: pollMs, mirrors: createMirrorScheduler(db(), deps) });
    const started = Date.now();
    const loop = extractor.loop(db(), "poll-test");
    try {
      while ((await mirror()).lastCommit !== c.four) {
        if (Date.now() - started > pollMs + 15_000) throw new Error("the poll never mirrored the push");
        await new Promise((r) => setTimeout(r, 50));
      }
    } finally {
      extractor.stop();
      await loop;
    }
    // Nothing asked for it but the poll, and it was there within an interval and a run.
    expect(Date.now() - started).toBeLessThan(pollMs + 10_000);

    // The renamed file keeps its page, which follows it to its new folder and name; the emptied folder goes to the trash.
    const renamed = (await db().select().from(pages).where(eq(pages.id, old.id)))[0]!;
    expect(renamed).toMatchObject({ title: "renamed", parentId: (await pageTitled("moved"))!.id, trashedAt: null });
    expect(renamed.aliases).toContain("old");
    expect((await versionsOf(old.id)).map((v) => v.sourceCommit)).toEqual([c.one]);
    expect((await pageTitled("sub"))!.trashedAt).not.toBeNull();
    const readme = (await pageTitled("The handbook"))!;
    expect((await versionsOf(readme.id)).map((v) => v.sourceCommit)).toEqual([c.one, c.four]);
  });

  it("a second run does nothing, nor does a run begun again from where a dead one began", async () => {
    const count = async () => (await db().select({ id: versions.id }).from(versions).innerJoin(pages, eq(pages.id, versions.pageId)).where(eq(pages.spaceId, space.id))).length;
    const before = await count();
    expect(await mirrorNow(space.id, deps)).toMatchObject({ outcome: "up-to-date" });
    // As if every run since the first had died before its end, with what it wrote left behind: its
    // mirror_files and last commit are the first run's, and the same commits are read again.
    await db().transaction(async (tx) => {
      await tx.delete(mirrorFiles).where(eq(mirrorFiles.spaceId, space.id));
      await tx.insert(mirrorFiles).values(filesAtTwo);
      await tx.update(mirrors).set({ lastCommit: c.two }).where(eq(mirrors.spaceId, space.id));
    });
    expect(await mirrorNow(space.id, deps)).toMatchObject({ outcome: "mirrored", since: c.two, counts: { files: 0, versions: 0, folders: 0 } });
    expect(await count()).toBe(before);
    expect((await pagesNow()).filter((p) => !p.trashedAt).map((p) => p.title).sort()).toEqual(["Alpha", "deck.pdf", "docs", "moved", "Newcomer", "renamed", "The handbook"].sort());
    expect((await mirror()).lastCommit).toBe(c.four);
  });

  it("two processes at once: one runs, the other is told it is busy, and nothing is written twice", async () => {
    up.write("docs/a.md", "# Alpha\n\nThe fourth draft.\n");
    c.five = up.push("Fourth draft", mia, "2026-08-05T10:00:00Z");
    const other = postgres(process.env.DATABASE_URL!, { max: 2, onnotice: () => {} });
    try {
      const results = await Promise.all([runMirror(space.id, deps), runMirror(space.id, { ...deps, db: drizzle(other, { schema }), sql: other })]);
      expect(results.filter((r) => r.ok && r.outcome === "mirrored")).toHaveLength(1);
      expect(results.every((r) => (r.ok ? true : r.reason === "busy"))).toBe(true);
    } finally {
      await other.end();
    }
    const alpha = (await pageTitled("Alpha"))!;
    expect((await versionsOf(alpha.id)).filter((v) => v.sourceCommit === c.five)).toHaveLength(1);
    expect(await mirrorNow(space.id, deps)).toMatchObject({ outcome: "up-to-date" });
  });

  it("changing what it follows reads everything again: files newly covered arrive, files no longer covered go to the trash", async () => {
    const { setMirror } = await import("./config");
    await setMirror(db(), admin, space.id, { repository: up.bare, branch: "main", paths: ["docs/**", "notes/**"], readersChosen: true });
    expect((await mirror()).lastCommit).toBeNull();
    const r = await mirrorNow(space.id, deps);
    expect(r).toMatchObject({ outcome: "mirrored", since: null, counts: { versions: 1 } });
    expect((await pageTitled("Private"))?.trashedAt).toBeNull();
    expect((await pageTitled("The handbook"))!.trashedAt).not.toBeNull();
    // Nothing already here was made again.
    expect((await pagesNow()).filter((p) => p.title === "Alpha")).toHaveLength(1);
    // A pending run for it was asked for when it changed.
    const asked = await db().select({ id: jobOutbox.id }).from(jobOutbox).where(and(eq(jobOutbox.kind, MIRROR_JOB), isNull(jobOutbox.doneAt), sql`${jobOutbox.payload}->>'spaceId' = ${space.id}`));
    expect(asked).toHaveLength(1);
  });
});
