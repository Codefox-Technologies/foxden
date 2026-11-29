#!/usr/bin/env node
/**
 * Usage: DATABASE_URL=postgres://... [FENNEC_DB_APP_PASSWORD=...] node scripts/db-migrate.mjs [--bootstrap]
 *
 * `--bootstrap` then sets up a fresh install (scripts/bootstrap.mjs), and on
 * any other database only says there is nothing to do. The compose migrate
 * one-shot passes it; `npm run db:migrate` does not, so CI, e2e and Codefox's
 * own databases still get migrations and then Codefox's seed. A flag rather
 * than a second command: an image older than this ignores it, so a rollback
 * that keeps the new compose file still starts.
 *
 * On an instance whose only door is the password and which has no admin yet,
 * it then prints the first owner's one-time setup link (scripts/setup-link.mjs),
 * a fresh one each run.
 *
 * The migrate one-shot itself is the suite's (`packages/shared/src/db/migrate-cli.mjs`): the guard, the client
 * and the role tail live there, and every product's script is this data shim. Plain node, this product's own
 * postgres. DATABASE_URL is the owner; with FENNEC_DB_APP_PASSWORD set (the compose migrate one-shot always sets
 * it) the runtime login `fennec_app` is made or brought back to its grants (scripts/runtime-role.mjs): what the
 * app, the worker and the MCP server connect as. Unset (development, CI's owner-only job), nothing changes.
 */
import path from "node:path";
import { fileURLToPath } from "node:url";
import postgres from "postgres";
import { runMigrateCli } from "../packages/shared/src/db/migrate-cli.mjs";
import { bootstrapFirstInstall } from "./bootstrap.mjs";
import { FENNEC_RUNTIME_ROLE } from "./runtime-role.mjs";
import { issueSetupLink, setupLinkLines } from "./setup-link.mjs";

const { url } = await runMigrateCli({
  postgres,
  product: "fennec",
  migrationsDir: path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "src", "db", "migrations"),
  appPasswordEnv: "FENNEC_DB_APP_PASSWORD",
  roles: FENNEC_RUNTIME_ROLE,
});

if (process.argv.includes("--bootstrap")) {
  // The CLI's migration client is already ended; this one is the bootstrap's own.
  const sql = postgres(url, { max: 1, onnotice: () => {} });
  try {
    for (const line of await bootstrapFirstInstall(sql, process.env)) console.log(line);
    // Never fails the start: the link is a convenience, and break-glass still works without it.
    const issued = await issueSetupLink(sql, process.env).catch((err) => ({
      skipped: err instanceof Error ? err.message : String(err),
    }));
    if ("link" in issued) for (const line of setupLinkLines(issued)) console.log(line);
    else if ("skipped" in issued) console.log(`! setup link skipped: ${issued.skipped}`);
  } finally {
    await sql.end();
  }
}
