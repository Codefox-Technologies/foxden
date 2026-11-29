#!/usr/bin/env node
/**
 * Seed Codefox Auth from the two live products. **Read-only on both sources.**
 *
 *   node scripts/import-from-products.mjs \
 *     --recall-sqlite /snapshots/recall.db \
 *     --fennec-url "postgres://auth_import:...@localhost:5433/codefox_crm" \
 *     [--apply] [--report path.json]
 *
 * `--dry-run` is the default and needs no flag: without `--apply` this writes
 * nothing anywhere, and says exactly what it would have written.
 *
 * See `docs/import-runbook.md` for taking the snapshots, the role-limited
 * Fennec URL, reading the JSON report, and undoing an `--apply`.
 *
 * Four things keep the products safe, and they are independent of each other:
 *
 *  1. The SQLite handle is opened `readOnly: true` — SQLite itself refuses a
 *     write, so a bug cannot become a UPDATE.
 *  2. Every Fennec statement runs inside a `SET TRANSACTION READ ONLY` block —
 *     Postgres itself refuses a write, on top of the role-limited URL the
 *     runbook specifies (defence in depth: neither is trusted alone).
 *  3. Both sources are checksummed before and after the run, and a change
 *     fails the run loudly. The SQLite check runs *before* any target write, so
 *     a source that moved cannot even reach `--apply`.
 *  4. `src/modules/import/service.ts` — where every decision is made — has no
 *     source handle at all. It is handed rows.
 */
import { createHash } from "node:crypto";
import { createReadStream, existsSync } from "node:fs";
import { writeFile } from "node:fs/promises";
import { registerHooks } from "node:module";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { pipeline } from "node:stream/promises";
import { fileURLToPath } from "node:url";
import postgres from "postgres";

// ── Module aliases for plain Node ────────────────────────────────────────────
// The same `@/` and `@codefox/shared` mappings that tsconfig `paths`,
// `next.config.mjs` and both vitest configs already state — restated here
// because this script runs under bare `node`, which reads none of them. That
// repetition is the documented house pattern for this repo (no root workspace,
// nothing hoists, every consumer states its mapping out loud), not a shortcut.
//
// Node ≥ 22.18 strips TypeScript types natively, so importing `.ts` needs no
// loader beyond this resolution. `node:sqlite` needs ≥ 22.13.
const APP_SRC = new URL("../src/", import.meta.url);
const SHARED_SRC = new URL("../../../packages/shared/src/", import.meta.url);
const HAS_EXTENSION = /\.(ts|mjs|cjs|js|json)$/;

function resolveSourceUrl(url) {
  const href = url.href;
  const candidates = HAS_EXTENSION.test(href)
    ? [href]
    : [`${href}.ts`, `${href}/index.ts`, `${href}.js`, `${href}/index.js`];
  for (const candidate of candidates) {
    if (existsSync(fileURLToPath(candidate))) return candidate;
  }
  throw new Error(`cannot resolve ${href} (tried ${candidates.join(", ")})`);
}

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier.startsWith("@/")) {
      return { url: resolveSourceUrl(new URL(specifier.slice(2), APP_SRC)), shortCircuit: true };
    }
    if (specifier.startsWith("@codefox/shared/")) {
      const rest = specifier.slice("@codefox/shared/".length);
      return { url: resolveSourceUrl(new URL(rest, SHARED_SRC)), shortCircuit: true };
    }
    if (specifier.startsWith(".") && context.parentURL) {
      // Extensionless relative imports (`./schema`) are what tsc and every
      // bundler accept and bare Node does not.
      try {
        return nextResolve(specifier, context);
      } catch {
        return {
          url: resolveSourceUrl(new URL(specifier, context.parentURL)),
          shortCircuit: true,
        };
      }
    }
    return nextResolve(specifier, context);
  },
});

// ── Arguments ────────────────────────────────────────────────────────────────
// Parsed before anything is imported from `src/`: `@/db/client` builds its pool
// at module scope, so importing it parses env — and `--help` must not need a
// DATABASE_URL to print itself.

const USAGE = `Usage: node scripts/import-from-products.mjs [options]

  --recall-sqlite <path>   Read-only snapshot of Recall's SQLite file
  --fennec-url <url>       Read-only Postgres URL for Fennec (or FENNEC_DATABASE_URL)
  --corsac-url <url>       Read-only Postgres URL for Corsac (or CORSAC_DATABASE_URL)
  --apply                  Write the rows. Without this, nothing is written.
  --report <path>          Where to write the JSON report
  --help

At least one source is required.`;

function parseArgs(argv) {
  const args = { apply: false, recallSqlite: null, fennecUrl: null, corsacUrl: null, report: null };
  for (let i = 0; i < argv.length; i += 1) {
    const flag = argv[i];
    const value = () => {
      const next = argv[i + 1];
      if (next === undefined || next.startsWith("--")) throw new Error(`${flag} needs a value`);
      i += 1;
      return next;
    };
    switch (flag) {
      case "--apply":
        args.apply = true;
        break;
      case "--dry-run":
        args.apply = false;
        break;
      case "--recall-sqlite":
        args.recallSqlite = value();
        break;
      case "--fennec-url":
        args.fennecUrl = value();
        break;
      case "--corsac-url":
        args.corsacUrl = value();
        break;
      case "--report":
        args.report = value();
        break;
      case "--help":
      case "-h":
        console.log(USAGE);
        process.exit(0);
        break;
      default:
        throw new Error(`unknown argument: ${flag}`);
    }
  }
  return args;
}

let args;
try {
  args = parseArgs(process.argv.slice(2));
  args.fennecUrl ??= process.env.FENNEC_DATABASE_URL ?? null;
  args.corsacUrl ??= process.env.CORSAC_DATABASE_URL ?? null;
  if (!args.recallSqlite && !args.fennecUrl && !args.corsacUrl) throw new Error("no source given");
  if (args.fennecUrl && args.fennecUrl === process.env.DATABASE_URL) {
    // Pointing the "source" at this service's own database would make the
    // importer read the rows it is about to write. Refuse rather than produce
    // a report that looks fine.
    throw new Error("--fennec-url is this service's own DATABASE_URL");
  }
  if (args.corsacUrl && args.corsacUrl === process.env.DATABASE_URL) {
    throw new Error("--corsac-url is this service's own DATABASE_URL");
  }
  if (args.corsacUrl && args.corsacUrl === args.fennecUrl) {
    // Two flags on one database would import every row twice under two app
    // ids — a silent doubling the report would present as a clean run.
    throw new Error("--corsac-url and --fennec-url point at the same database");
  }
  if (args.recallSqlite && !existsSync(args.recallSqlite)) {
    throw new Error(`no such file: ${args.recallSqlite}`);
  }
} catch (error) {
  console.error(`${error.message}\n\n${USAGE}`);
  process.exit(2);
}

const { createImportStore, runImport } = await import("../src/modules/import/service.ts");
const { env } = await import("../src/config/env.ts");
const { db, sql: authSql } = await import("../src/db/client.ts");

async function fileChecksum(file) {
  const hash = createHash("sha256");
  await pipeline(createReadStream(file), hash);
  return `sha256:${hash.digest("hex")}`;
}

/**
 * Recall: SQLite, opened `readOnly: true`.
 *
 * The file is hashed before the handle opens and again after it closes. SQLite
 * can touch a database file it has only read (journal/WAL bookkeeping), so this
 * is not paranoia — it is how the runbook's "snapshot first" instruction is
 * enforced rather than merely requested.
 */
async function readRecall(file) {
  const before = await fileChecksum(file);
  const database = new DatabaseSync(file, { readOnly: true });
  let rows;
  try {
    rows = database
      .prepare("select id, email, name, image, org_id, role from users order by id")
      .all();
  } finally {
    database.close();
  }
  const after = await fileChecksum(file);

  return {
    rows: rows.map((r) => ({
      app: "recall",
      externalUserId: String(r.id ?? ""),
      email: String(r.email ?? ""),
      name: r.name == null ? null : String(r.name),
      image: r.image == null ? null : String(r.image),
      role: String(r.role ?? ""),
      sourceOrgId: r.org_id == null ? null : String(r.org_id),
      disabled: false, // Recall has no disabled column.
    })),
    digests: { file: before, fileAfter: after, rows: rows.length },
  };
}

/**
 * Fennec: Postgres, every statement inside one `READ ONLY` transaction.
 *
 * The `users`/`auth_sessions` checksums are computed **in the database** and
 * only a digest comes back — proving the tables are untouched without pulling
 * session tokens or the whole user table across the wire to do it.
 */
async function readFennec(client) {
  return client.begin(async (tx) => {
    await tx`SET TRANSACTION READ ONLY`;
    const rows = await tx`
      select id, email, name, role::text as role, disabled_at
      from users
      order by id`;
    const digests = await fennecDigests(tx);
    return {
      rows: rows.map((r) => ({
        app: "fennec",
        externalUserId: String(r.id ?? ""),
        email: String(r.email ?? ""),
        name: r.name == null ? null : String(r.name),
        image: null, // Fennec stores no avatar.
        role: String(r.role ?? ""),
        sourceOrgId: null, // Fennec has no org column at all — see amendment G2.
        disabled: r.disabled_at != null,
      })),
      digests: { ...digests, rows: rows.length },
    };
  });
}

async function fennecDigests(tx) {
  const [users] = await tx`
    select
      coalesce(md5(string_agg(
        id || ':' || email || ':' || coalesce(name, '') || ':' || role::text || ':' ||
        coalesce(disabled_at::text, ''), ',' order by id)), 'empty') as digest,
      count(*)::int as n
    from users`;
  const [sessions] = await tx`
    select
      coalesce(md5(string_agg(
        id || ':' || user_id || ':' || coalesce(last_used_at::text, ''), ',' order by id)), 'empty') as digest,
      count(*)::int as n
    from auth_sessions`;
  return {
    users: `md5:${users.digest}`,
    usersRows: users.n,
    authSessions: `md5:${sessions.digest}`,
    authSessionsRows: sessions.n,
  };
}

/**
 * Corsac: Postgres, same shape as Fennec — one `READ ONLY` transaction, digests
 * computed in the database so no session row crosses the wire.
 *
 * Two columns differ from Fennec and both matter:
 *  - `deactivated_at` is Corsac's disabled flag (0010). Corsac cannot delete a
 *    user at all, so "gone" always presents as a live row with this set, and an
 *    importer that ignored it would re-enable people on the admin side.
 *  - `password_hash` is NULLABLE since SSO (0006) and is NEVER read here — not
 *    even into a digest. The digest below deliberately covers identity and
 *    status only; a credential does not need to be in a checksum to prove the
 *    table is untouched, and putting it there would put it in the report.
 *
 * Corsac has no org column (it is single-tenant by construction), so
 * `sourceOrgId` is null for the same reason Fennec's is.
 */
async function readCorsac(client) {
  return client.begin(async (tx) => {
    await tx`SET TRANSACTION READ ONLY`;
    const rows = await tx`
      select id, email, name, role, deactivated_at
      from users
      order by id`;
    const digests = await corsacDigests(tx);
    return {
      rows: rows.map((r) => ({
        app: "corsac",
        externalUserId: String(r.id ?? ""),
        email: String(r.email ?? ""),
        name: r.name == null ? null : String(r.name),
        image: null, // Corsac stores no avatar.
        role: String(r.role ?? ""),
        sourceOrgId: null,
        disabled: r.deactivated_at != null,
      })),
      digests: { ...digests, rows: rows.length },
    };
  });
}

async function corsacDigests(tx) {
  const [users] = await tx`
    select
      coalesce(md5(string_agg(
        id || ':' || email || ':' || coalesce(name, '') || ':' || role || ':' ||
        coalesce(deactivated_at::text, ''), ',' order by id)), 'empty') as digest,
      count(*)::int as n
    from users`;
  const [sessions] = await tx`
    select
      coalesce(md5(string_agg(
        id || ':' || user_id || ':' || expires_at::text, ',' order by id)), 'empty') as digest,
      count(*)::int as n
    from sessions`;
  return {
    users: `md5:${users.digest}`,
    usersRows: users.n,
    sessions: `md5:${sessions.digest}`,
    sessionsRows: sessions.n,
  };
}

/** A source that moved under us invalidates the whole run. */
function checkUnchanged(label, before, after, problems) {
  for (const key of Object.keys(before)) {
    if (before[key] !== after[key]) {
      problems.push({
        code: "source_mutated",
        app: label,
        subject: `${label}.${key}`,
        detail: `source checksum changed during the run (${before[key]} → ${after[key]})`,
      });
    }
  }
}

const startedAt = new Date();
const reportPath =
  args.report ??
  path.resolve(
    `codefox-auth-import-${args.apply ? "apply" : "dry-run"}-` +
      `${startedAt.toISOString().replace(/[:.]/g, "-")}.json`,
  );

let fennecClient = null;
let corsacClient = null;
let exitCode = 0;

try {
  const rows = [];
  const sources = { mode: args.apply ? "apply" : "dry-run" };
  const preFlight = [];

  if (args.recallSqlite) {
    const recall = await readRecall(args.recallSqlite);
    rows.push(...recall.rows);
    sources.recall = { path: path.resolve(args.recallSqlite), ...recall.digests };
    checkUnchanged("recall", { file: recall.digests.file }, { file: recall.digests.fileAfter }, preFlight);
  }

  if (args.fennecUrl) {
    fennecClient = postgres(args.fennecUrl, { max: 1, onnotice: () => {} });
    const fennec = await readFennec(fennecClient);
    rows.push(...fennec.rows);
    sources.fennec = fennec.digests;
  }

  if (args.corsacUrl) {
    corsacClient = postgres(args.corsacUrl, { max: 1, onnotice: () => {} });
    const corsac = await readCorsac(corsacClient);
    rows.push(...corsac.rows);
    sources.corsac = corsac.digests;
  }

  if (preFlight.length > 0) {
    // A source that changed while being read means the snapshot is not a
    // snapshot. Refuse before the target database is opened at all.
    console.error("REFUSED: a source database changed while being read:");
    for (const problem of preFlight) console.error(`  ${problem.code}  ${problem.detail}`);
    await writeFile(
      reportPath,
      `${JSON.stringify({ tool: "import-from-products", ok: false, exitCode: 1, sources, problems: preFlight }, null, 2)}\n`,
    );
    process.exitCode = 1;
  } else {
    const run = await runImport({
      rows,
      homeOrgId: env().HOME_ORG_ID,
      store: createImportStore(db),
      apply: args.apply,
      sources,
      now: startedAt,
    });
    exitCode = run.exitCode;

    // Re-read both sources after the write and prove they are byte-identical.
    // This is the acceptance criterion the runbook cites, run for real on every
    // apply rather than only in a test.
    const drift = [];
    if (args.apply && run.exitCode === 0) {
      if (args.recallSqlite) {
        const after = await fileChecksum(args.recallSqlite);
        checkUnchanged("recall", { file: sources.recall.file }, { file: after }, drift);
        sources.recall.fileAfterApply = after;
      }
      if (fennecClient) {
        const after = await fennecClient.begin(async (tx) => {
          await tx`SET TRANSACTION READ ONLY`;
          return fennecDigests(tx);
        });
        checkUnchanged(
          "fennec",
          { users: sources.fennec.users, authSessions: sources.fennec.authSessions },
          { users: after.users, authSessions: after.authSessions },
          drift,
        );
        sources.fennec.usersAfterApply = after.users;
        sources.fennec.authSessionsAfterApply = after.authSessions;
      }
      if (corsacClient) {
        const after = await corsacClient.begin(async (tx) => {
          await tx`SET TRANSACTION READ ONLY`;
          return corsacDigests(tx);
        });
        checkUnchanged(
          "corsac",
          { users: sources.corsac.users, sessions: sources.corsac.sessions },
          { users: after.users, sessions: after.sessions },
          drift,
        );
        sources.corsac.usersAfterApply = after.users;
        sources.corsac.sessionsAfterApply = after.sessions;
      }
    }

    const report = { ...run.report, sources, problems: [...run.report.problems, ...drift] };
    if (drift.length > 0) {
      report.ok = false;
      report.exitCode = 1;
      exitCode = 1;
    }

    await writeFile(reportPath, `${JSON.stringify(report, null, 2)}\n`);
    console.log(run.summary);
    for (const problem of drift) console.error(`  ${problem.code}  ${problem.detail}`);
    console.log(`\nJSON report: ${reportPath}`);
    process.exitCode = exitCode;
  }
} catch (error) {
  console.error(`import failed: ${error.message}`);
  process.exitCode = 1;
} finally {
  if (fennecClient) await fennecClient.end();
  if (corsacClient) await corsacClient.end();
  await authSql.end();
}
