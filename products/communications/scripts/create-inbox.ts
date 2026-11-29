import { randomUUID } from "node:crypto";
import { pathToFileURL } from "node:url";
import { sql } from "drizzle-orm";
import { config } from "@/lib/config";
import { createDatabase, type Database } from "@/lib/db/client";
import { INBOX_SLUG } from "@/lib/domain/inboxes";

/**
 * The bootstrap path: it creates the first inbox at install time, before any staff account exists, so unlike
 * `createInboxChannel` it takes no actor, writes no audit row and is idempotent — running the installer twice
 * must not fail. An operator adding a channel later does it in Settings or over MCP, where there is somebody to
 * attribute it to.
 */
export type CreateInboxInput = { name: string; slug: string };

export async function createInbox(db: Database, input: CreateInboxInput): Promise<"created" | "unchanged"> {
  const name = input.name.trim();
  const slug = input.slug.trim();
  if (!name) throw new Error("An inbox name is required.");
  if (!INBOX_SLUG.test(slug)) throw new Error("The inbox slug must be lowercase letters, digits and single hyphens.");
  return db.transaction(async (transaction) => {
    const existing = await transaction.execute(sql`select name from inboxes where slug = ${slug} limit 1`);
    if (existing[0]) {
      if (String(existing[0].name) === name) return "unchanged";
      throw new Error(`An inbox already exists with the name ${String(existing[0].name)} for slug ${slug}.`);
    }
    await transaction.execute(sql`insert into inboxes (id, name, slug) values (${randomUUID()}::uuid, ${name}, ${slug})`);
    return "created";
  });
}

async function main(): Promise<void> {
  const [name = "", slug = "", ...extra] = process.argv.slice(2);
  if (extra.length > 0 || !name || !slug) throw new Error('Usage: npm run create-inbox -- "<name>" <slug>');
  const connection = createDatabase(config().DATABASE_URL);
  try {
    const result = await createInbox(connection.db, { name, slug });
    console.log(`Inbox ${result}: ${slug} (${name.trim()})`);
  } finally {
    await connection.close();
  }
}

const entry = process.argv[1];
if (entry && import.meta.url === pathToFileURL(entry).href) await main();
