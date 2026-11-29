import { execFileSync, spawn, spawnSync } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import { afterAll, describe, expect, it } from "vitest";
import type { Db } from "@/lib/db/client";
import * as schema from "@/lib/db/schema";
import { newId } from "@/lib/ids";
import { chunks, PNG } from "@/lib/test/pdf";
import { seedOrg, seedPerson, seedSpace } from "@/lib/test/shell-factories";
import { storeBlob } from "./blobs";
import { purgeFileVersions } from "./purge";
import { volumeStore } from "./store";
import { sweepBlobs } from "./sweep";
import { uploadDocImage, uploadFilePage, uploadFileVersion } from "./upload";

/**
 * The restore drill (design §15.3, last paragraph), for real: deploy/backup.sh and deploy/restore.sh
 * as they run on a box, against a database in the test container and a file store in a temporary
 * directory, with the box's `docker compose exec db` swapped for `docker exec` into the test container.
 *
 *   uploads, new copies, doc images, purges and the sweeper all running (and blobs going stale for the
 *   sweeper to take) -> backup.sh, killed with SIGKILL part way through its copy -> backup.sh again,
 *   which cleans up after the killed run and resumes the copy -> the writers stop -> restore.sh into a
 *   fresh database and an empty store -> every blob the restored database refers to is there and hashes
 *   to its name.
 *
 * Run it with `npm run test:drill` (LIBRARY_TEST_PG_NAME names the container it execs into).
 */
const CONTAINER = process.env.LIBRARY_TEST_PG_NAME;
const SOURCE_DB = "library_files_drill_test";
const TARGET_DB = "library_files_restore_test";
const ROOT = path.resolve(__dirname, "../..");
const PASSPHRASE = "drill-passphrase-0123456789";
const sha = (b: Buffer) => createHash("sha256").update(b).digest("hex");

function psql(database: string, statement: string): string {
  return execFileSync("docker", ["exec", CONTAINER!, "psql", "-v", "ON_ERROR_STOP=1", "-U", "postgres", "-d", database, "-tAc", statement], { encoding: "utf8" });
}

describe("the restore drill", () => {
  if (!CONTAINER) throw new Error("the drill execs into the test database's container: set LIBRARY_TEST_PG_NAME (npm run db:test prints it)");
  const urlFor = (name: string) => {
    const url = new URL(process.env.DATABASE_URL!);
    url.pathname = `/${name}`;
    return url.toString();
  };
  const work = mkdtempSync(path.join(os.tmpdir(), "library-restore-drill-"));
  const storeDir = path.join(work, "store");
  const backupDir = path.join(work, "backups");
  const restoredDir = path.join(work, "restored-store");
  mkdirSync(storeDir);
  mkdirSync(restoredDir);
  const pools: Array<ReturnType<typeof postgres>> = [];
  const connect = (name: string): Db => {
    const pool = postgres(urlFor(name), { max: 6, onnotice: () => {} });
    pools.push(pool);
    return drizzle(pool, { schema });
  };
  afterAll(async () => {
    await Promise.all(pools.map((p) => p.end()));
    for (const name of [SOURCE_DB, TARGET_DB]) psql("postgres", `DROP DATABASE IF EXISTS ${name} WITH (FORCE)`);
    rmSync(work, { recursive: true, force: true });
  });

  const scriptEnv = {
    ...process.env,
    COMPOSE_DIR: work,
    BACKUP_DIR: backupDir,
    BACKUP_PASSPHRASE: PASSPHRASE,
    BACKUP_DB_EXEC: `docker exec -i ${CONTAINER}`,
    BACKUP_DB_USER: "postgres",
    BACKUP_DB_NAME: SOURCE_DB,
    BACKUP_FILES_DIR: storeDir,
  };
  /** Each file in the copy, by name, with its inode: a file copied again gets a new one (cp, then mv). */
  const copyFiles = () => {
    const base = path.join(backupDir, "files", "blobs");
    const out = new Map<string, number>();
    if (!existsSync(base)) return out;
    for (const fan of readdirSync(base)) for (const f of readdirSync(path.join(base, fan))) if (!f.endsWith(".partial")) out.set(f, statSync(path.join(base, fan, f)).ino);
    return out;
  };
  const copied = () => copyFiles().size;

  it("restores a backup taken while uploads, purges and the sweeper run and its copy was interrupted, with every referenced blob present and whole", async () => {
    for (const name of [SOURCE_DB, TARGET_DB]) psql("postgres", `DROP DATABASE IF EXISTS ${name} WITH (FORCE)`);
    psql("postgres", `CREATE DATABASE ${SOURCE_DB}`);
    const migrated = spawnSync("node", ["scripts/db-migrate.mjs"], { cwd: ROOT, env: { ...process.env, DATABASE_URL: urlFor(SOURCE_DB) }, encoding: "utf8" });
    expect(migrated.status, migrated.stderr).toBe(0);
    const db = connect(SOURCE_DB);
    const store = volumeStore(storeDir);
    const deps = { db, store, maxBytes: 10 * 1024 * 1024 };

    // A library with enough files that the copy takes a while: file pages, their copies, and a doc's images.
    const org = await seedOrg(db);
    const admin = await seedPerson(org, { role: "admin" }, db);
    const space = await seedSpace(org, { members: [[admin.id, "manage"]] }, db);
    const actor = { ...admin, kind: "person" as const };
    const pageIds: string[] = [];
    for (let i = 0; i < 300; i++) {
      const made = await uploadFilePage({ actor, spaceId: space.id, fileName: `seed ${i}.bin`, body: chunks(randomBytes(2000 + i * 10)) }, deps);
      if (!made.ok) throw new Error(made.message);
      pageIds.push(made.pageId);
    }
    const docId = newId("pge");
    await db.insert(schema.pages).values({ id: docId, organisationId: org.id, spaceId: space.id, sortKey: "z0", kind: "doc", title: "Notes with images" });
    await uploadDocImage({ actor, organisationId: org.id, pageId: docId, body: chunks(PNG) }, deps);

    // Stale blobs for the sweeper to take while the backup runs: unreferenced past the retention period.
    const stale = async () => {
      const blob = await storeBlob(db, store, chunks(randomBytes(500)), { maxBytes: 1e6 });
      await db.execute(sql`UPDATE blobs SET unreferenced_since = now() - interval '40 days' WHERE hash = ${blob.hash}`);
    };
    for (let i = 0; i < 40; i++) await stale();

    // The writers: uploads, new copies, purges, the sweeper, all at once, until the backups are done.
    let running = true;
    const tally = { uploads: 0, copies: 0, purges: 0, swept: 0, images: 0 };
    const pick = () => pageIds[Math.floor(Math.random() * pageIds.length)]!;
    const writers = [
      (async () => {
        while (running) {
          const made = await uploadFilePage({ actor, spaceId: space.id, fileName: "during.bin", body: chunks(randomBytes(3000)) }, deps);
          if (made.ok) (pageIds.push(made.pageId), tally.uploads++);
        }
      })(),
      (async () => {
        while (running) {
          const made = await uploadFileVersion({ actor, organisationId: org.id, pageId: pick(), fileName: "copy.bin", body: chunks(randomBytes(2500)) }, deps);
          if (made.ok) tally.copies++;
          const png = Buffer.concat([PNG, randomBytes(16)]); // still a PNG to the sniffer, new bytes
          if ((await uploadDocImage({ actor, organisationId: org.id, pageId: docId, body: chunks(png) }, deps)).ok) tally.images++;
        }
      })(),
      (async () => {
        while (running) {
          const purged = await purgeFileVersions({ actorId: admin.id, organisationId: org.id, pageId: pick(), versions: [1], reason: "drill" }, db);
          if (purged.ok && purged.versions.length) tally.purges++;
          await new Promise((r) => setTimeout(r, 5));
        }
      })(),
      (async () => {
        while (running) {
          await stale();
          tally.swept += (await sweepBlobs(db, store, { retentionDays: 35 })).deleted.length;
        }
      })(),
    ];

    let copiedByFirst = 0;
    try {
      // The first backup is killed outright part way through its copy, as a reboot would.
      const first = spawn("bash", ["deploy/backup.sh"], { cwd: ROOT, env: scriptEnv, detached: true, stdio: ["ignore", "pipe", "pipe"] });
      let firstLog = "";
      first.stdout.on("data", (d) => (firstLog += d));
      first.stderr.on("data", (d) => (firstLog += d));
      const firstExit = new Promise<{ code: number | null; signal: NodeJS.Signals | null }>((r) => first.on("exit", (code, signal) => r({ code, signal })));
      for (let i = 0; i < 2000 && copied() < 25; i++) await new Promise((r) => setTimeout(r, 10));
      process.kill(-first.pid!, "SIGKILL");
      const killed = await firstExit;
      expect(killed.signal, firstLog).toBe("SIGKILL");
      const left = copyFiles();
      copiedByFirst = left.size;
      expect(copiedByFirst).toBeGreaterThanOrEqual(25);
      expect(readdirSync(backupDir).filter((f) => f.endsWith(".dump.gpg"))).toEqual([]);
      expect(readdirSync(backupDir).some((f) => f.startsWith(".run."))).toBe(true); // its plaintext, left behind

      // The second run cleans up after it and resumes the copy.
      const second = spawnSync("bash", ["deploy/backup.sh"], { cwd: ROOT, env: scriptEnv, encoding: "utf8" });
      expect(second.status, second.stdout + second.stderr).toBe(0);
      expect(second.stdout).toMatch(/removed what an interrupted run left behind/);
      const newlyCopied = Number(/copied (\d+) new file/.exec(second.stdout)![1]);
      expect(newlyCopied).toBeGreaterThan(0);
      // It did not start again from nothing: every file the killed run left that the copy still keeps
      // is the same file (its inode), not a second copy. Counting cannot show it: "copied N" counts
      // files the prune then removes (nothing refers to them), so the copy can end with fewer than N.
      const after = copyFiles();
      const kept = [...left].filter(([name]) => after.has(name));
      expect(kept.length).toBeGreaterThan(0);
      for (const [name, ino] of kept) expect(after.get(name), name).toBe(ino);
      expect(second.stdout).toMatch(/proved: every file the dump refers to is in the copy and verified/);
      expect(readdirSync(backupDir).some((f) => f.startsWith(".run."))).toBe(false);
    } finally {
      running = false;
      await Promise.all(writers);
    }
    expect(tally.uploads + tally.copies).toBeGreaterThan(0);
    expect(tally.purges).toBeGreaterThan(0);
    expect(tally.swept).toBeGreaterThan(0);

    const [dumpFile] = readdirSync(backupDir).filter((f) => f.endsWith(".dump.gpg"));
    const manifest = readFileSync(path.join(backupDir, dumpFile!.replace(".dump.gpg", ".manifest")), "utf8").trim().split("\n");

    // Restore into a fresh database and an empty store.
    const restoreEnv = {
      ...process.env,
      COMPOSE_DIR: work,
      BACKUP_DIR: backupDir,
      BACKUP_PASSPHRASE: PASSPHRASE,
      RESTORE_DB_EXEC: `docker exec -i ${CONTAINER}`,
      RESTORE_DB_USER: "postgres",
      RESTORE_DB_NAME: TARGET_DB,
      RESTORE_FILES_DIR: restoredDir,
      RESTORE_SERVICES: "",
      // No compose stack here, and the drill reads as the test server's superuser: no runtime login to make.
      RESTORE_GRANTS: "",
    };
    const restored = spawnSync("bash", ["deploy/restore.sh", path.join(backupDir, dumpFile!)], { cwd: ROOT, env: restoreEnv, encoding: "utf8" });
    expect(restored.status, restored.stdout + restored.stderr).toBe(0);

    const target = connect(TARGET_DB);
    const referenced = ((await target.execute(sql`
      SELECT hash FROM blob_refs UNION SELECT blob_hash FROM versions WHERE blob_hash IS NOT NULL`)) as unknown as Array<{ hash: string }>).map((r) => r.hash).sort();
    expect(referenced.length).toBeGreaterThan(300);
    expect(referenced).toEqual([...manifest].sort());
    const missing = referenced.filter((h) => {
      const file = path.join(restoredDir, "blobs", h.slice(0, 2), h);
      return !existsSync(file) || sha(readFileSync(file)) !== h;
    });
    expect(missing).toEqual([]);
    console.log(
      `[drill] during the backups: ${tally.uploads} uploads, ${tally.copies} new copies, ${tally.images} doc images, ${tally.purges} purges, ${tally.swept} blobs swept; ` +
        `the killed run had copied ${copiedByFirst} files; the dump refers to ${manifest.length}, all restored and verified`,
    );

    // And a backup whose copy has lost a file it needs is refused before anything is touched.
    const lost = manifest[0]!;
    rmSync(path.join(backupDir, "files", "blobs", lost.slice(0, 2), lost));
    const pages = psql(TARGET_DB, "SELECT count(*) FROM pages").trim();
    const refused = spawnSync("bash", ["deploy/restore.sh", path.join(backupDir, dumpFile!)], { cwd: ROOT, env: restoreEnv, encoding: "utf8" });
    expect(refused.status, refused.stderr).toBe(2);
    expect(refused.stderr).toMatch(/missing from the copy/);
    expect(psql(TARGET_DB, "SELECT count(*) FROM pages").trim()).toBe(pages);
  });
});
