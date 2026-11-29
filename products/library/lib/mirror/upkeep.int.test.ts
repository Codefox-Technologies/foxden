/**
 * A mirror's upkeep (§5.7): its webhook secret rotated, §5.7's explicit choice asked again when the
 * space's readers widen, and its settings in an export (never its credential or webhook secret) that
 * an import sets up again to carry on from where it got to.
 */
import { createWriteStream, readFileSync } from "node:fs";
import path from "node:path";
import { pipeline } from "node:stream/promises";
import { gunzipSync } from "node:zlib";
import { and, asc, eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { POST as webhook } from "@/app/api/mirrors/[spaceId]/github/route";
import { getDb } from "@/lib/db/client";
import { audit, mirrorFiles, mirrors, spaces } from "@/lib/db/schema";
import { startExport } from "@/lib/export/export";
import { importArchive } from "@/lib/import/archive";
import { firstAdmin, freshInstall, freshStore, tempDir, type FreshInstall } from "@/lib/import/test-fixtures";
import { addMemberByEmail, setMemberRight, setSpaceVisibility } from "@/lib/spaces/write";
import { seedOrg, seedPerson } from "@/lib/test/shell-factories";
import { mirrorBox, rotateWebhookSecret } from "./config";
import { mirrorDeps, mirroredSpace, mirrorNow, removeTemp, Upstream, webhookSecret } from "./test-fixtures";
import { signDelivery } from "./webhook";

const db = () => getDb();
const mirrorOf = async (spaceId: string) => (await db().select().from(mirrors).where(eq(mirrors.spaceId, spaceId)))[0]!;

async function deliver(spaceId: string, secret: string) {
  const body = JSON.stringify({ ref: "refs/heads/main" });
  const res = await webhook(
    new Request("http://localhost/x", { method: "POST", headers: { "x-github-event": "push", "x-github-delivery": crypto.randomUUID(), "x-hub-signature-256": signDelivery(secret, body) }, body }),
    { params: Promise.resolve({ spaceId }) },
  );
  return res.status;
}

describe("a mirror's upkeep", () => {
  const up = new Upstream();
  const deps = mirrorDeps();
  let org: Awaited<ReturnType<typeof seedOrg>>;
  let admin: Awaited<ReturnType<typeof seedPerson>>;
  let member: Awaited<ReturnType<typeof seedPerson>>;
  let space: { id: string; slug: string };

  beforeAll(async () => {
    org = await seedOrg();
    admin = await seedPerson(org, { role: "admin", name: "Ada Admin" });
    member = await seedPerson(org, { name: "Mo Member" });
    up.write("docs/a.md", "# Alpha\n\nSee [the runbook](runbook.md).\n");
    up.write("docs/runbook.md", "# Runbook\n");
    up.push("Start", { name: "Ada", email: admin.email }, "2026-09-01T10:00:00Z");
    // Only its maker reads it: no choice is asked at set up.
    space = await mirroredSpace(admin, up.bare, ["docs/**"], { visibility: "private" });
    expect((await mirrorOf(space.id)).readersChosenBy).toBeNull();
    await mirrorNow(space.id, deps);
  });

  afterAll(removeTemp);

  describe("its webhook secret", () => {
    it("is rotated by a manager who manages the space: the old one is refused from then on", async () => {
      const old = await webhookSecret(space.id);
      expect(await deliver(space.id, old)).toBe(202);
      await rotateWebhookSecret(db(), admin, space.id);
      const fresh = await webhookSecret(space.id);
      expect(fresh).not.toBe(old);
      expect(await deliver(space.id, old)).toBe(401);
      expect(await deliver(space.id, fresh)).toBe(202);
      const [row] = await db().select().from(audit).where(and(eq(audit.subjectId, space.id), eq(audit.action, "mirror.webhook_rotated")));
      expect(row).toMatchObject({ actorId: admin.id, detail: {} });
    });

    it("is never rotated by anyone else", async () => {
      await expect(rotateWebhookSecret(db(), member, space.id)).rejects.toThrow("Only a manager changes a mirror's webhook secret.");
    });
  });

  describe("§5.7's choice, asked again when its readers widen", () => {
    it("refuses a wider rung until the choice is made, and records who made it", async () => {
      // An agent of the organisation (the brain's, which a fresh install makes on its own) is no person, and no git
      // reader: the choice counts the people it would let in, so it says the same before and after one appears.
      await seedPerson(org, { kind: "agent", name: "Brain" });
      await expect(setSpaceVisibility(db(), admin, space.id, "org")).rejects.toThrow(/This space mirrors .*upstream\. 1 more person would read its files, whether or not they can read it in git\. Say you mean them to, then save again\./);
      expect((await db().select().from(spaces).where(eq(spaces.id, space.id)))[0]!.visibility).toBe("private");
      await setSpaceVisibility(db(), admin, space.id, "org", { mirrorReadersChosen: true });
      const m = await mirrorOf(space.id);
      expect(m.readersChosenBy).toBe(admin.id);
      expect(m.readersChosenAt).not.toBeNull();
      const [row] = await db().select().from(audit).where(and(eq(audit.subjectId, space.id), eq(audit.action, "mirror.readers_chosen")));
      expect(row).toMatchObject({ actorId: admin.id, detail: { newReaders: 1, visibility: "org" } });
    });

    it("asks nothing to narrow it, or to add someone who reads it already", async () => {
      await addMemberByEmail(db(), admin, space.id, member.email, "read");
      await setSpaceVisibility(db(), admin, space.id, "private");
      await setMemberRight(db(), admin, space.id, member.id, null);
    });

    it("asks before adding someone who could not read it", async () => {
      await expect(addMemberByEmail(db(), admin, space.id, member.email, "read")).rejects.toThrow(/1 more person would read its files/);
      await addMemberByEmail(db(), admin, space.id, member.email, "read", { mirrorReadersChosen: true });
    });
  });

  describe("in an export", () => {
    let fresh: FreshInstall;
    let file: string;
    afterAll(async () => fresh?.drop());

    it("carries what it follows and where it got to, never its credential or webhook secret", async () => {
      await db().update(mirrors).set({ credential: mirrorBox.encryptSecret("ghp_supersecrettoken123") }).where(eq(mirrors.spaceId, space.id));
      const sealed = (await mirrorOf(space.id)).credential!;
      const secret = await webhookSecret(space.id);
      file = path.join(tempDir(), "mirror.tar.gz");
      const started = await startExport({ viewer: admin, scope: { kind: "space", spaceId: space.id } }, { store: deps.store });
      if (!started.ok) throw new Error(started.message);
      await pipeline(started.stream, createWriteStream(file));
      const raw = gunzipSync(readFileSync(file)).toString("latin1");
      for (const s of ["ghp_supersecrettoken123", sealed, secret, (await mirrorOf(space.id)).webhookSecret]) expect(raw).not.toContain(s);
      expect(raw).toContain('"hadCredential": true');
      expect(raw).toContain(`"repository": ${JSON.stringify(up.bare)}`);
    });

    it("is set up again by an import, carrying on from its last commit, with a secret of its own and no credential", async () => {
      fresh = await freshInstall();
      const importer = await firstAdmin(fresh.db, { email: admin.email, name: "Ada Admin" });
      const report = await importArchive({ importer, file }, { db: fresh.db, store: freshStore() });
      if (!report.ok) throw new Error(report.message);
      expect(report.spaces.find((s) => s.id === space.id)?.note).toContain("Its mirror is set up again without its credential");
      const [before] = await db().select().from(mirrors).where(eq(mirrors.spaceId, space.id));
      const [after] = await fresh.db.select().from(mirrors).where(eq(mirrors.spaceId, space.id));
      expect(after).toMatchObject({ repository: before!.repository, branch: before!.branch, paths: before!.paths, lastCommit: before!.lastCommit, credential: null, readersChosenBy: importer.id });
      expect(after!.webhookSecret).not.toBe(before!.webhookSecret);
      const files = async (d: typeof fresh.db) => (await d.select({ path: mirrorFiles.path, pageId: mirrorFiles.pageId }).from(mirrorFiles).where(eq(mirrorFiles.spaceId, space.id)).orderBy(asc(mirrorFiles.path)));
      expect(await files(fresh.db)).toEqual(await files(db()));
    });
  });
});
