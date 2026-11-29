/**
 * SQL migration runner for Corsac, Pampas, Fennec and Codefox Auth. No bare
 * imports: it runs under plain `node` in images without shared's node_modules,
 * so the caller passes in its `postgres` client (which this ends).
 */
import { createHash } from "node:crypto";
import { readFile, readdir } from "node:fs/promises";
import path from "node:path";

/**
 * `checksum-equivalents.json` beside the migrations, when there is one: `{ "<file>": ["<sha256>", ...] }`, the other
 * whole-file checksums a migration of that name may be recorded under. The public copy rewrites words in some
 * migrations' comments and replaces one whole (tools/public-repo/export.py), so a box installed from a public image
 * recorded another checksum than a privately built one would; each pair is listed so a box moves between the two.
 * The recorded checksum is never rewritten, so an older runner (a rolled-back image) still reads every row.
 * `python3 tools/public-repo/export.py --source . --write-equivalents` writes the files; the export refuses a
 * changed migration whose pair is missing.
 *
 * @param {string} migrationsDir
 * @returns {Promise<Record<string, string[]>>}
 */
async function readEquivalents(migrationsDir) {
  try {
    return JSON.parse(await readFile(path.join(migrationsDir, "checksum-equivalents.json"), "utf8"));
  } catch (err) {
    if (err && err.code === "ENOENT") return {};
    throw err;
  }
}

/**
 * @param {import("postgres").Sql} sql
 * @param {string} migrationsDir
 */
export async function runMigrations(sql, migrationsDir) {
  let migrationLockHeld = false;

  try {
    await sql`SELECT pg_advisory_lock(hashtext('codefox-schema-migrations'))`;
    migrationLockHeld = true;
    await sql`
      CREATE TABLE IF NOT EXISTS schema_migrations (
        name text PRIMARY KEY,
        checksum text NOT NULL,
        applied_at timestamptz NOT NULL DEFAULT now()
      )`;

    const files = (await readdir(migrationsDir))
      // Skip dotfiles: macOS tar's `._*.sql` sidecars once took Codefox Auth down.
      .filter((f) => f.endsWith(".sql") && !f.startsWith("."))
      .sort();

    const applied = new Map(
      (await sql`SELECT name, checksum FROM schema_migrations`).map((r) => [
        r.name,
        r.checksum,
      ]),
    );

    const equivalents = await readEquivalents(migrationsDir);
    let ran = 0;
    for (const file of files) {
      const body = await readFile(path.join(migrationsDir, file), "utf8");
      const checksum = createHash("sha256").update(body).digest("hex");

      const prior = applied.get(file);
      if (prior) {
        // A listed pair counts only while this file is one of its members: an edited migration matches neither.
        const pair = equivalents[file] ?? [];
        if (prior !== checksum && !(pair.includes(checksum) && pair.includes(prior))) {
          throw new Error(
            `Migration ${file} was modified after being applied (checksum mismatch). ` +
              "Never edit an applied migration — add a new one.",
          );
        }
        continue;
      }

      console.log(`Applying ${file} ...`);
      await sql.begin(async (tx) => {
        // Fail fast instead of blocking writes forever if a DDL statement
        // can't get its lock (e.g. a routine deploy hitting a busy table).
        // No statement_timeout: legitimate data backfills may run long.
        await tx`SET LOCAL lock_timeout = '30s'`;
        await tx.unsafe(body);
        await tx`INSERT INTO schema_migrations (name, checksum) VALUES (${file}, ${checksum})`;
      });
      ran += 1;
    }

    console.log(ran === 0 ? "Database is up to date." : `Applied ${ran} migration(s).`);
  } finally {
    if (migrationLockHeld) {
      await sql`SELECT pg_advisory_unlock(hashtext('codefox-schema-migrations'))`;
    }
    await sql.end();
  }
}
