import { execFileSync, spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { drizzle } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import { afterAll, describe, expect, it } from "vitest";
import type { Db } from "@/lib/db/client";
import * as schema from "@/lib/db/schema";
import { chunks } from "@/lib/test/pdf";
import { seedOrg, seedPerson, seedSpace } from "@/lib/test/shell-factories";
import { volumeStore } from "./store";
import { uploadFilePage } from "./upload";

/**
 * backup.sh's proof (§15.3) on a file an earlier run verified: it hashed only files new to the copy and
 * did not even look for the others, so a file lost from both the store and the copy since still passed
 * as proved. Run with `npm run test:drill` (LIBRARY_TEST_PG_NAME set).
 */
const CONTAINER = process.env.LIBRARY_TEST_PG_NAME;
const DB_NAME = "library_backup_proof_test";
const ROOT = path.resolve(__dirname, "../..");

function psql(database: string, statement: string): string {
  return execFileSync("docker", ["exec", CONTAINER!, "psql", "-v", "ON_ERROR_STOP=1", "-U", "postgres", "-d", database, "-tAc", statement], { encoding: "utf8" });
}

describe("backup.sh's proof", () => {
  if (!CONTAINER) throw new Error("set LIBRARY_TEST_PG_NAME");
  const url = new URL(process.env.DATABASE_URL!);
  url.pathname = `/${DB_NAME}`;
  const work = mkdtempSync(path.join(os.tmpdir(), "library-backup-proof-"));
  const storeDir = path.join(work, "store");
  const backupDir = path.join(work, "backups");
  mkdirSync(storeDir);
  const pool = postgres(url.toString(), { max: 4, onnotice: () => {} });
  afterAll(async () => {
    await pool.end();
    psql("postgres", `DROP DATABASE IF EXISTS ${DB_NAME} WITH (FORCE)`);
    rmSync(work, { recursive: true, force: true });
  });
  const env = {
    ...process.env,
    COMPOSE_DIR: work,
    BACKUP_DIR: backupDir,
    BACKUP_PASSPHRASE: "proof-passphrase-0123456789",
    BACKUP_DB_EXEC: `docker exec -i ${CONTAINER}`,
    BACKUP_DB_USER: "postgres",
    BACKUP_DB_NAME: DB_NAME,
    BACKUP_FILES_DIR: storeDir,
  };

  it("looks for every file the dump refers to on every run, not only the ones it has not hashed yet", async () => {
    psql("postgres", `DROP DATABASE IF EXISTS ${DB_NAME} WITH (FORCE)`);
    psql("postgres", `CREATE DATABASE ${DB_NAME}`);
    const migrated = spawnSync("node", ["scripts/db-migrate.mjs"], { cwd: ROOT, env: { ...process.env, DATABASE_URL: url.toString() }, encoding: "utf8" });
    expect(migrated.status, migrated.stderr).toBe(0);
    const db = drizzle(pool, { schema }) as unknown as Db;
    const store = volumeStore(storeDir);
    const org = await seedOrg(db);
    const admin = await seedPerson(org, { role: "admin" }, db);
    const space = await seedSpace(org, { members: [[admin.id, "manage"]] }, db);
    const made = await uploadFilePage({ actor: { ...admin, kind: "person" }, spaceId: space.id, fileName: "a.bin", body: chunks(randomBytes(5000)) }, { db, store });
    if (!made.ok) throw new Error(made.message);
    await uploadFilePage({ actor: { ...admin, kind: "person" }, spaceId: space.id, fileName: "b.bin", body: chunks(randomBytes(5000)) }, { db, store });

    const first = spawnSync("bash", ["deploy/backup.sh"], { cwd: ROOT, env, encoding: "utf8" });
    expect(first.status, first.stdout + first.stderr).toBe(0);

    // The bytes are lost from the store and from the copy both; the database still refers to them.
    const where = (dir: string) => path.join(dir, "blobs", made.hash.slice(0, 2), made.hash);
    rmSync(where(storeDir));
    rmSync(where(path.join(backupDir, "files")));
    const second = spawnSync("bash", ["deploy/backup.sh"], { cwd: ROOT, env, encoding: "utf8" });
    expect(second.status, second.stdout).not.toBe(0);
    expect(second.stderr).toContain(`missing from the copy: ${made.hash}`);
  });
});
