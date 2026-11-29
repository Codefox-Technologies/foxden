// Apply lib/schema.pg.sql (and the enabled features' schemas) to the Postgres
// database at DATABASE_URL, then — once — import an earlier build's SQLite
// file (scripts/sqlite-import.mjs).
// Usage: DATABASE_URL=postgres://… node scripts/migrate.mjs
//
// The schema is fully idempotent (`create ... if not exists`, `add column if
// not exists`, `create or replace function`) so this runs on every boot from
// the entrypoint without harm. The version ledger records the applied schema
// hash for observability — a mismatch tells you a deploy has a newer schema
// than the last one this database saw.
//
// Importable: the executable body only runs when this file is the process
// entrypoint, so tests can import the helpers directly.

import { readFileSync } from "node:fs";
import { fileURLToPath, pathToFileURL } from "node:url";
import { dirname, join } from "node:path";
import { createHash } from "node:crypto";
import postgres from "postgres";
import { importSqlite } from "./sqlite-import.mjs";

const __dirname = dirname(fileURLToPath(import.meta.url));
const appRoot = join(__dirname, "..");

/** A legacy per-feature flag counts only as an explicit 1/true. */
function legacyFlagOn(value) {
  const normalized = value?.trim().toLowerCase();
  return normalized === "1" || normalized === "true";
}

/** `lib/deployment.ts` `deploymentMode`, repeated: this runs as plain node. */
function isManaged(env) {
  const explicit = env.ARCTIC_DEPLOYMENT?.trim().toLowerCase();
  if (explicit === "managed" || explicit === "selfhost") return explicit === "managed";
  return Boolean(env.CODEFOX_AUTH_ORIGIN);
}

function readManifest(root) {
  const manifest = JSON.parse(readFileSync(join(root, "features", "manifest.json"), "utf8"));
  if (!Array.isArray(manifest.extensions)) {
    throw new Error("Feature manifest must contain an extensions array");
  }
  for (const feature of manifest.extensions) {
    if (
      !feature ||
      typeof feature.id !== "string" ||
      (feature.legacyEnv !== undefined && typeof feature.legacyEnv !== "string") ||
      (feature.requires !== undefined && typeof feature.requires !== "string") ||
      (feature.managed !== undefined && typeof feature.managed !== "boolean") ||
      (feature.schema !== undefined && typeof feature.schema !== "string")
    ) {
      throw new Error("Feature manifest contains an invalid entry");
    }
  }
  return manifest;
}

/**
 * Read the core schema plus schemas owned by enabled distribution features.
 * Keeping this manifest data-only lets Arctic remove private features without
 * changing its migration engine. Enablement mirrors `lib/feature-schema.ts`
 * `isFeatureEnabled` exactly (`ARCTIC_FEATURES`, legacy flag, managed default,
 * `requires`); `lib/feature-schema.test.ts` holds the two to each other.
 *
 * @param {Readonly<Record<string, string | undefined>>} [env]
 * @param {string} [root]
 */
export function loadSchemaDocuments(env = process.env, root = appRoot) {
  const documents = [
    {
      id: "core",
      path: join(root, "lib", "schema.pg.sql"),
    },
  ];
  const manifest = readManifest(root);
  const listed = (env.ARCTIC_FEATURES ?? "").toLowerCase().split(/[\s,]+/).filter(Boolean);
  const isEnabled = (id) => {
    const feature = manifest.extensions.find((entry) => entry.id === id);
    if (!feature) return false;
    if (feature.requires && !isEnabled(feature.requires)) return false;
    return (
      listed.includes(feature.id) ||
      (feature.legacyEnv !== undefined && legacyFlagOn(env[feature.legacyEnv])) ||
      (feature.managed === true && isManaged(env))
    );
  };
  for (const feature of manifest.extensions) {
    if (feature.schema && isEnabled(feature.id)) {
      documents.push({ id: feature.id, path: join(root, feature.schema) });
    }
  }
  return documents.map((document) => ({
    ...document,
    sql: readFileSync(document.path, "utf8"),
  }));
}

/**
 * Every feature's schema, enabled or not — what the SQLite import needs, so a
 * feature switched off since its rows were written still has a table for them.
 * Manifest order, which puts a feature after the one it `requires`.
 *
 * @param {string} [root]
 */
export function loadAllFeatureSchemas(root = appRoot) {
  return readManifest(root)
    .extensions.filter((feature) => feature.schema)
    .map((feature) => ({ id: feature.id, sql: readFileSync(join(root, feature.schema), "utf8") }));
}

/** Content hash of the exact ordered schema set applied in this distribution. */
export function schemaVersion(documents) {
  const hash = createHash("sha256");
  for (const document of documents) hash.update(document.id).update("\0").update(document.sql);
  return hash.digest("hex").slice(0, 16);
}

/** Advisory-lock key for schema application; lib/db.ts applySchema uses the same. */
const SCHEMA_LOCK = 7_301_990_001;

/**
 * The whole boot migration against an open pool: schema, the one-shot SQLite
 * import, then the tenancy backfill (after the import, so the default org row
 * does not count as "Postgres already holds data").
 *
 * @param {import("postgres").Sql} sql
 * @param {{ env?: Record<string, string | undefined>, root?: string, sqlitePath?: string, log?: (msg: string) => void }} [opts]
 */
export async function migrate(sql, { env = process.env, root = appRoot, sqlitePath, log = console.log } = {}) {
  const schemas = loadSchemaDocuments(env, root);
  const version = schemaVersion(schemas);

  await sql.begin(async (tx) => {
    await tx`select pg_advisory_xact_lock(${SCHEMA_LOCK})`;
    for (const schema of schemas) await tx.unsafe(schema.sql);
  });

  const imported = await importSqlite(sql, sqlitePath, { featureSchemas: loadAllFeatureSchemas(root), log });
  if (!imported.imported) log(`[sqlite-import] skipped: ${imported.reason}.`);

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
    // Safe on every boot (not one-shot): current code never writes `scheduled`
    // with a null bot_id, so only legacy pre-upcoming-status rows can match.
    // Flips them forward to `upcoming` so the due-sweep picks them up, keeping
    // the promoted column and the JSON doc in sync.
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

/** Wait for the database to accept connections: the entrypoint can beat it. */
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
    // Refuse rather than let the server start on its in-memory store: a box
    // whose compose file predates Postgres would otherwise come up looking
    // empty and lose every meeting recorded until someone noticed. Failing
    // here fails the health gate, and the updater puts the previous build back.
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

  // The SQLite file an earlier build wrote, if this box has one. Same literal
  // as that build's production default.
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

// Run only as a script, not on import (tests import the helpers above).
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  await main();
}
