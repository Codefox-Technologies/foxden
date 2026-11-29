/**
 * The migrate one-shot every Postgres product runs in its image: the DATABASE_URL guard, the max:1 client, the
 * migration run (migrate.mjs) and the optional runtime-role tail (roles.mjs). One CLI, not a copy per product:
 * the scripts it replaced were thirteen near-identical files
 * whose only differences were a directory name, an env var name and an options object.
 *
 * Each product's scripts/db-migrate.mjs is a data shim over this (its migrations directory, its password
 * variable, its runtime-role options). Migrations themselves stay in the owning product; this owns no SQL.
 *
 * Plain JS with no bare imports, like migrate.mjs and roles.mjs: it runs under plain `node` in images without
 * shared's node_modules, so the caller passes its own `postgres` factory. The wording and the exit codes are a
 * contract with the deploy tooling that runs the compose `migrate` one-shot (the updater's health wait,
 * deploy/restore.sh, CI), byte-identical with the scripts this replaced:
 *  - no DATABASE_URL: `DATABASE_URL is required` on stderr, exit 1;
 *  - the migration run's and the role tail's own lines (migrate.mjs's `Applying …`, `Database is up to date.`,
 *    `Applied N migration(s).`, and `Runtime login <role> is in place.`), a failure propagating as an unhandled
 *    rejection and exit 1.
 */
import { runMigrations } from "./migrate.mjs";
import { ensureGrants, ensureRoles, roleOptions } from "./roles.mjs";

/**
 * @param {object} opts
 * @param {typeof import("postgres")} opts.postgres the caller's postgres factory (no bare imports in this module)
 * @param {string} opts.product the product id, e.g. "cape"; must agree with `roles.product`
 * @param {string} opts.migrationsDir the product's migrations directory (*.sql in name order)
 * @param {string} [opts.appPasswordEnv] the variable the runtime login's password comes from, e.g.
 *   "CAPE_DB_APP_PASSWORD"; unset or empty means no role tail (development, CI's owner-only job)
 * @param {Parameters<typeof roleOptions>[0]} [opts.roles] the product's runtime-role options (its
 *   scripts/runtime-role.mjs constant); required when the password is set
 * @param {(ctx: { url: string }) => Promise<void>} [opts.afterMigrations] run between the migrations and the role
 *   tail on the same validated url (Library's hybrid-search vectors), so its output order is unchanged
 * @returns {Promise<{ url: string }>} the validated DATABASE_URL, for a product's own steps after the CLI
 *   (Fennec's `--bootstrap`)
 */
export async function runMigrateCli({
  postgres,
  product,
  migrationsDir,
  appPasswordEnv,
  roles,
  afterMigrations,
}) {
  if (typeof postgres !== "function") throw new Error("runMigrateCli: the caller's postgres factory is required");
  if (typeof migrationsDir !== "string" || migrationsDir.length === 0) {
    throw new Error("runMigrateCli: migrationsDir is required");
  }
  const url = process.env.DATABASE_URL;
  if (!url) {
    console.error("DATABASE_URL is required");
    process.exit(1);
  }

  // Ends its own client.
  await runMigrations(postgres(url, { max: 1, onnotice: () => {} }), migrationsDir);
  if (afterMigrations) await afterMigrations({ url });

  const appPassword = appPasswordEnv === undefined ? undefined : process.env[appPasswordEnv];
  if (appPassword) {
    if (!roles) throw new Error(`runMigrateCli: roles options are required when ${appPasswordEnv} is set`);
    const o = roleOptions(roles);
    if (o.product !== product) {
      throw new Error(`runMigrateCli: roles options are ${o.product}'s, not ${product}'s`);
    }
    const owner = postgres(url, { max: 1, onnotice: () => {} });
    try {
      await ensureRoles(owner, { ...o, password: appPassword });
      await ensureGrants(owner, o);
      console.log(`Runtime login ${o.role} is in place.`);
    } finally {
      await owner.end();
    }
  }
  return { url };
}
