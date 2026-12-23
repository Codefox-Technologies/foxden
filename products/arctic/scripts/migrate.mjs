// Applies lib/schema.pg.sql, on every boot, so the schema must stay idempotent. Refuses an empty database
// beside a SQLite file an earlier build wrote.
// DATABASE_URL=postgres://… node scripts/migrate.mjs
// The ledger records the schema's hash. The body runs only when this file is the entrypoint, so tests can
// import the helpers.

import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath, pathToFileURL } from "node:url";
import { dirname, join } from "node:path";
import { createHash } from "node:crypto";
import postgres from "postgres";

const __dirname = dirname(fileURLToPath(import.meta.url));
const appRoot = join(__dirname, "..");

export function loadSchemaDocuments(root = appRoot) {
  const path = join(root, "lib", "schema.pg.sql");
  return [{ id: "core", path, sql: readFileSync(path, "utf8") }];
}

export function schemaVersion(documents) {
  const hash = createHash("sha256");
  for (const document of documents) hash.update(document.id).update("\0").update(document.sql);
  return hash.digest("hex").slice(0, 16);
}

/** lib/db.ts applySchema uses the same key. */
const SCHEMA_LOCK = 7_301_990_001;

const SQLITE_IMPORT_MIGRATION = "sqlite-import";

/**
 * The SQLite importer is gone, so a box with only that file beside an empty Postgres would boot empty and look
 * like data loss. It stops here instead, and the updater puts the previous build back.
 * @param {import("postgres").Sql} sql
 * @param {string | undefined} sqlitePath
 */
export async function refuseUnimportedSqlite(sql, sqlitePath) {
  if (!sqlitePath || !existsSync(sqlitePath)) return;
  const [done] = await sql`select 1 as one from schema_migrations where version = ${SQLITE_IMPORT_MIGRATION}`;
  if (done) return;
  const [held] = await sql`select (select count(*) from meetings) + (select count(*) from users) as n`;
  // count(*) is int8, which postgres.js hands back as a string.
  if (Number(held.n) > 0) return;
  throw new Error(
    `${sqlitePath} is an SQLite database from before Arctic moved to Postgres, and Postgres holds no data: ` +
      `this build no longer imports it, so starting would show an empty install. ` +
      `Update this box through a release that still has the importer first (a build from before the SQLite import was removed), ` +
      `let it import, then update to this one. If the file is stale and an empty install is what you want, move it out of the volume and start again.`,
  );
}

/**
 * The whole boot migration against an open pool: schema, the SQLite guard,
 * then the tenancy backfill.
 *
 * @param {import("postgres").Sql} sql
 * @param {{ env?: Record<string, string | undefined>, root?: string, sqlitePath?: string, log?: (msg: string) => void }} [opts]
 */
export async function migrate(sql, { env = process.env, root = appRoot, sqlitePath, log = console.log } = {}) {
  const schemas = loadSchemaDocuments(root);
  const version = schemaVersion(schemas);

  await sql.begin(async (tx) => {
    await tx`select pg_advisory_xact_lock(${SCHEMA_LOCK})`;
    for (const schema of schemas) await tx.unsafe(schema.sql);
  });

  await refuseUnimportedSqlite(sql, sqlitePath);

  const domains = (env.ALLOWED_EMAIL_DOMAINS || "codefox.ai")
    .split(",")
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean);
  const defaultDomain = domains[0] || "codefox.ai";
  const orgId = "org_" + defaultDomain.replace(/[^a-z0-9]+/g, "_").replace(/^_+|_+$/g, "");
  const orgName = defaultDomain.split(".")[0].replace(/^./, (c) => c.toUpperCase());

  const backfilled = await sql.begin(async (tx) => {
    await tx`
      insert into organizations (id, domain, name) values (${orgId}, ${defaultDomain}, ${orgName})
      on conflict (id) do nothing`;
    const backfill = await tx`update meetings set org_id = ${orgId} where org_id is null`;
    // Safe on every boot: only rows from before the `upcoming` status are `scheduled` with a null bot_id. The
    // column and the JSON doc stay in sync.
    await tx`
      update meetings
         set status = 'upcoming',
             data   = data || jsonb_build_object('status', 'upcoming')
       where status = 'scheduled'
         and bot_id is null
         and calendar_event_id is not null`;
    await tx`
      insert into schema_migrations (version) values (${version})
      on conflict (version) do update set applied_at = arctic_now()`;
    return backfill.count;
  });

  log(`Tenancy: default org ${orgId}; backfilled ${backfilled} meeting(s).`);
  log(`Migration applied (version ${version}).`);
}

/** The entrypoint can start before the database. */
async function waitForDatabase(sql, attempts = 30) {
  for (let i = 1; ; i++) {
    try {
      await sql`select 1`;
      return;
    } catch (err) {
      if (i >= attempts) throw err;
      await new Promise((resolve) => setTimeout(resolve, 1000));
    }
  }
}

async function main() {
  const url = process.env.DATABASE_URL?.trim();
  if (!url) {
    // Refuse rather than start on the in-memory store: a box whose compose file predates Postgres would come up
    // empty and lose every meeting recorded since. A failure here fails the health gate, and the updater puts the
    // previous build back.
    if (process.env.ALLOW_MEMORY_DB === "1") {
      console.log("DATABASE_URL is not set and ALLOW_MEMORY_DB=1: running on the in-memory store.");
      return;
    }
    console.error(
      "DATABASE_URL is not set. This build of Arctic stores its data in Postgres: update the stack's " +
        "docker-compose.yml (it adds the `db` service and sets DATABASE_URL), then start it again.",
    );
    process.exitCode = 1;
    return;
  }

  // The same path as that build's production default.
  const sqlitePath =
    process.env.DATABASE_PATH?.trim() ||
    (process.env.NODE_ENV === "production" ? "/app/data/recall.db" : undefined);

  const sql = postgres(url, { max: 1, onnotice: () => {} });
  try {
    await waitForDatabase(sql);
    await migrate(sql, { sqlitePath });
  } catch (err) {
    console.error("Migration FAILED:", err instanceof Error ? err.message : err);
    process.exitCode = 1;
  } finally {
    await sql.end({ timeout: 5 });
  }
}

// Tests import the helpers above.
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  await main();
}
