import { createHash } from "node:crypto";
import { readFile, readdir } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import postgres from "postgres";
import { expandChassis } from "../packages/shared/src/db/chassis.mjs";
import { ensureRuntimeRole } from "./runtime-role";

const defaultMigrationsDirectory = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "lib", "db", "migrations");
const lockName = "codefox-communications-schema-migrations";

export async function migrate(url: string, migrationsDirectory = defaultMigrationsDirectory): Promise<number> {
  const client = postgres(url, { max: 1, onnotice: () => {} });
  let locked = false;
  try {
    await client`select pg_advisory_lock(hashtext(${lockName}))`;
    locked = true;
    await client`
      create table if not exists schema_migrations (
        name text primary key,
        checksum text not null,
        applied_at timestamptz not null default now()
      )
    `;

    const files = (await readdir(migrationsDirectory)).filter((name) => name.endsWith(".sql")).sort();
    const applied = new Map((await client<{ name: string; checksum: string }[]>`
      select name, checksum from schema_migrations
    `).map((row) => [row.name, row.checksum]));
    const packaged = new Set(files);
    const missing = [...applied.keys()].filter((name) => !packaged.has(name)).sort();
    if (missing.length > 0) {
      throw new Error(`Applied migration files are missing from the packaged migration set: ${missing.join(", ")}`);
    }
    let count = 0;

    for (const name of files) {
      const body = await readFile(path.join(migrationsDirectory, name), "utf8");
      const checksum = createHash("sha256").update(body).digest("hex");
      const prior = applied.get(name);
      if (prior) {
        if (prior !== checksum) {
          throw new Error(`Migration ${name} was modified after it was applied (checksum mismatch). Add a new migration instead.`);
        }
        continue;
      }

      // A `\chassis <name>@<n>` line includes a suite table's definition (packages/shared/src/db/chassis.mjs); the
      // checksum above stays the file's own bytes.
      const statements = expandChassis(body, name);
      await client.begin(async (transaction) => {
        await transaction`set local lock_timeout = '30s'`;
        await transaction.unsafe(statements);
        await transaction`insert into schema_migrations (name, checksum) values (${name}, ${checksum})`;
      });
      count += 1;
    }
    return count;
  } finally {
    if (locked) await client`select pg_advisory_unlock(hashtext(${lockName}))`;
    await client.end();
  }
}

const entry = process.argv[1];
if (entry && import.meta.url === pathToFileURL(entry).href) {
  const url = process.env.DATABASE_URL;
  if (!url) throw new Error("DATABASE_URL is required");
  const count = await migrate(url);
  console.log(count === 0 ? "Database is up to date." : `Applied ${count} migration(s).`);
  // DATABASE_URL is the owner here. With the runtime login's password set (the compose file's `migrate` service),
  // make `communications_app` or bring it back to its grants, so a table this run added reaches it.
  const appPassword = process.env.COMMUNICATIONS_DB_APP_PASSWORD;
  if (appPassword) {
    const owner = postgres(url, { max: 1, onnotice: () => {} });
    try {
      await ensureRuntimeRole(owner, appPassword);
      console.log("Runtime login communications_app is in place.");
    } finally {
      await owner.end();
    }
  }
}
