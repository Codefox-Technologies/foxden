// One-shot: copy an earlier build's SQLite database into Postgres.
//
// Arctic stored everything in one SQLite file (DATABASE_PATH, /app/data/recall.db
// in production) until it moved to Postgres. The first boot of the Postgres
// build finds that file and copies every row across, once, before the server
// starts (scripts/migrate.mjs calls importSqlite). Nobody has to run anything.
//
// What makes this safe to ship to a live box:
//
//  - The SQLite file is only ever READ (opened read-only) and never deleted. It
//    is the rollback copy: if the new build fails its health gate, the updater
//    puts the previous image back and that image reads the same file again, as
//    if nothing had happened. Nothing written after the cutover travels back.
//  - All of it happens in ONE Postgres transaction. Row counts are compared
//    table by table before commit; any mismatch, any row Postgres refuses, any
//    table this script does not know how to carry, and the whole import rolls
//    back, the boot fails, and the box keeps its previous build. Postgres is
//    never left half-filled.
//  - It runs once. The `sqlite-import` row in schema_migrations is written in
//    the same transaction; every later boot sees it and skips.
//  - It will not merge. A Postgres database that already holds meetings or
//    users but no import marker is refused rather than mixed with the file.
//
// What it does not carry: SQLite's full-text shadow tables. Postgres builds its
// own meeting and chat search columns from the rows as they land, and the
// transcript blind index (bi_terms) is filled by the app's transcript sweep a
// minute after boot — the SQLite index was contentless and cannot be read back.
// Transcript search misses older meetings until that sweep has run.

import { existsSync } from "node:fs";
import Database from "better-sqlite3";

/** Ledger key for the import. Never change it. */
export const SQLITE_IMPORT_MIGRATION = "sqlite-import";

/**
 * The last one-shot the SQLite build ran on its own file. A file without it was
 * last opened by a build old enough to still keep transcripts inside the meeting
 * document; boot that build's successor once (it moves them) before upgrading.
 */
const REQUIRED_SQLITE_MIGRATION = "2026-07-27-transcript-out-of-json-doc";

/**
 * Tables copied, parents before children. `seq` is filled from SQLite's rowid
 * where Postgres keeps insertion order in a column instead.
 */
const TABLES = [
  { name: "organizations" },
  { name: "users" },
  { name: "meetings", json: ["data"] },
  { name: "meeting_share_links" },
  { name: "transcript_segments", seqFromRowid: true },
  { name: "transcript_redactions" },
  { name: "meeting_chat_messages" },
  { name: "user_invites" },
  { name: "org_settings" },
  { name: "calendar_connections" },
  { name: "app_secrets" },
  { name: "people_images" },
  { name: "oauth_clients" },
  { name: "oauth_codes" },
  { name: "oauth_tokens" },
  { name: "meeting_reminders" },
  { name: "org_branding" },
  { name: "mcp_call_out", seqFromRowid: true },
  // Seeded by the schema with its start sentinel; the file's cursor replaces it.
  { name: "mcp_directive_cursor", replace: true },
  { name: "mcp_disabled_connections" },
  { name: "mcp_disabled_identities" },
  { name: "mcp_disabled_tools" },
  { name: "mcp_tool_call_limits" },
  { name: "sidecar_sessions", feature: "sidecar" },
  { name: "sidecar_agent_assist_sessions", feature: "agent-assist" },
  { name: "sidecar_agent_assist_cards", feature: "agent-assist", seqFromRowid: true },
  { name: "sidecar_brand_moments", feature: "brand-moment" },
];

/**
 * SQLite tables that are deliberately left behind: the FTS5 indexes and their
 * shadow tables (rebuilt natively in Postgres), SQLite's own bookkeeping, and
 * the SQLite build's migration ledger.
 */
function leftBehind(name) {
  return (
    name === "schema_migrations" ||
    name.startsWith("sqlite_") ||
    /^(meetings_fts|meeting_chat_messages_fts|transcript_segments_bi|transcript_segments_fts)(_|$)/.test(name)
  );
}

const BATCH = 500;

/**
 * Copy the SQLite database at `sqlitePath` into the Postgres database behind
 * `sql`, once. Returns what happened; throws (having changed nothing) on any
 * failure.
 *
 * @param {import("postgres").Sql} sql
 * @param {string | undefined} sqlitePath
 * @param {{ featureSchemas: Array<{ id: string, sql: string }>, log?: (msg: string) => void }} opts
 *   featureSchemas: EVERY feature's Postgres schema (not only the enabled ones),
 *   so a feature switched off since its rows were written still has a table to
 *   receive them.
 * @returns {Promise<{ imported: boolean, reason?: string, counts?: Record<string, number> }>}
 */
export async function importSqlite(sql, sqlitePath, { featureSchemas, log = console.log }) {
  const [done] = await sql`select applied_at from schema_migrations where version = ${SQLITE_IMPORT_MIGRATION}`;
  if (done) return { imported: false, reason: `already imported (${done.applied_at})` };
  if (!sqlitePath || !existsSync(sqlitePath)) return { imported: false, reason: "no SQLite database to import" };

  const lite = new Database(sqlitePath, { readonly: true, fileMustExist: true });
  try {
    const integrity = lite.pragma("integrity_check", { simple: true });
    if (integrity !== "ok") throw new Error(`${sqlitePath} fails its integrity check (${integrity}); not importing it`);

    const liteTables = new Set(
      lite.prepare(`select name from sqlite_master where type = 'table'`).all().map((r) => r.name),
    );
    if (!liteTables.has("meetings")) {
      throw new Error(`${sqlitePath} is not an Arctic database (it has no meetings table); not importing it`);
    }
    const ledger = liteTables.has("schema_migrations")
      ? new Set(lite.prepare(`select version from schema_migrations`).all().map((r) => r.version))
      : new Set();
    if (!ledger.has(REQUIRED_SQLITE_MIGRATION)) {
      throw new Error(
        `${sqlitePath} was last opened by a build older than 28 Jul 2026 (it lacks the ` +
          `${REQUIRED_SQLITE_MIGRATION} step). Boot the last SQLite release of Arctic on it once, then upgrade.`,
      );
    }
    // Postgres enforces every foreign key; SQLite only did when a connection
    // asked it to. Name any orphan here rather than letting one insert fail
    // halfway through with a constraint error.
    const orphans = lite.pragma("foreign_key_check");
    if (orphans.length) {
      const where = [...new Set(orphans.map((o) => `${o.table} -> ${o.parent}`))].join(", ");
      throw new Error(`${sqlitePath} has ${orphans.length} row(s) pointing at missing parents (${where}); not importing it`);
    }
    const known = new Set(TABLES.map((t) => t.name));
    const unknown = [...liteTables].filter((name) => !known.has(name) && !leftBehind(name));
    if (unknown.length) {
      throw new Error(`${sqlitePath} has tables this import does not carry (${unknown.join(", ")}); not importing it`);
    }

    const counts = {};
    await sql.begin(async (tx) => {
      const [held] = await tx`
        select (select count(*) from meetings) + (select count(*) from users) as n`;
      // count(*) is int8, which postgres.js hands back as a string unless the
      // pool says otherwise; Number() so the comparison does not depend on it.
      if (Number(held.n) > 0) {
        throw new Error(
          `Postgres already holds data but was never filled from ${sqlitePath}. Refusing to merge the two. ` +
            `If this database is the one to keep, move the SQLite file out of the way and restart.`,
        );
      }

      // A feature table present in the file gets its table here even if the
      // feature is switched off now: its rows are data, not configuration.
      for (const feature of featureSchemas) {
        const owns = TABLES.some((t) => t.feature === feature.id && liteTables.has(t.name));
        if (owns) await tx.unsafe(feature.sql);
      }

      for (const table of TABLES) {
        if (!liteTables.has(table.name)) continue;
        const pgColumns = new Set(
          (
            await tx`
              select column_name from information_schema.columns
               where table_schema = current_schema() and table_name = ${table.name}
                 and is_generated = 'NEVER'`
          ).map((r) => r.column_name),
        );
        const liteColumns = lite
          .prepare(`select name from pragma_table_info(?)`)
          .all(table.name)
          .map((r) => r.name);
        const dropped = liteColumns.filter((c) => !pgColumns.has(c));
        if (dropped.length) {
          throw new Error(`${table.name} has columns Postgres has no place for (${dropped.join(", ")}); not importing`);
        }
        const columns = [...liteColumns, ...(table.seqFromRowid ? ["seq"] : [])];
        const select = `select ${liteColumns.map((c) => `"${c}"`).join(", ")}${
          table.seqFromRowid ? ", rowid as seq" : ""
        } from "${table.name}" order by rowid`;

        if (table.replace) await tx`delete from ${tx(table.name)}`;
        let copied = 0;
        let batch = [];
        const flush = async () => {
          if (!batch.length) return;
          await tx`insert into ${tx(table.name)} ${tx(batch, columns)}`;
          copied += batch.length;
          batch = [];
        };
        for (const row of lite.prepare(select).iterate()) {
          // JSON columns land as jsonb: parse here so the driver sends the
          // document, not a quoted string of it.
          for (const c of table.json ?? []) row[c] = tx.json(JSON.parse(row[c]));
          batch.push(row);
          if (batch.length === BATCH) await flush();
        }
        await flush();

        const expected = lite.prepare(`select count(*) as n from "${table.name}"`).get().n;
        const [landed] = await tx`select count(*) as n from ${tx(table.name)}`;
        if (copied !== expected || Number(landed.n) !== expected) {
          throw new Error(`${table.name}: SQLite has ${expected} rows, ${landed.n} landed in Postgres; rolled back`);
        }
        counts[table.name] = expected;

        if (table.seqFromRowid) {
          // The identity carries on after the highest imported rowid, so a new
          // row never reuses a seq an open client may already hold as a cursor.
          await tx`
            select setval(pg_get_serial_sequence(${table.name}, 'seq'),
                          greatest((select max(seq) from ${tx(table.name)}), 1))`;
        }
      }

      await tx`insert into schema_migrations (version) values (${SQLITE_IMPORT_MIGRATION})`;
    });

    const summary = Object.entries(counts)
      .filter(([, n]) => n > 0)
      .map(([t, n]) => `${t} ${n}`)
      .join(", ");
    log(`[sqlite-import] copied ${sqlitePath} into Postgres: ${summary || "no rows"}.`);
    log(`[sqlite-import] ${sqlitePath} was only read, and is left in place as the rollback copy.`);
    return { imported: true, counts };
  } finally {
    lite.close();
  }
}
