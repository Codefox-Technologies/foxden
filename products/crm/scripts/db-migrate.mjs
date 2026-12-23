#!/usr/bin/env node
/**
 * Usage: DATABASE_URL=postgres://... [FENNEC_DB_APP_PASSWORD=...] node scripts/db-migrate.mjs
 * [--bootstrap]
 *
 * `--bootstrap` then sets up a fresh install (scripts/bootstrap.mjs) and, where the password is the only
 * door and there is no admin, prints a one-time setup link (scripts/setup-link.mjs). A flag rather than a
 * second command: an older image ignores it, so a rollback that keeps the new compose file still starts.
 * DATABASE_URL is the owner. With FENNEC_DB_APP_PASSWORD set, the runtime login `fennec_app` is made or
 * brought back to its grants (scripts/runtime-role.mjs).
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
  // The CLI's migration client is already ended.
  const sql = postgres(url, { max: 1, onnotice: () => {} });
  try {
    for (const line of await bootstrapFirstInstall(sql, process.env)) console.log(line);
    // Never fails the start: break-glass still works without the link.
    const issued = await issueSetupLink(sql, process.env).catch((err) => ({
      skipped: err instanceof Error ? err.message : String(err),
    }));
    if ("link" in issued) for (const line of setupLinkLines(issued)) console.log(line);
    else if ("skipped" in issued) console.log(`! setup link skipped: ${issued.skipped}`);
  } finally {
    await sql.end();
  }
}
