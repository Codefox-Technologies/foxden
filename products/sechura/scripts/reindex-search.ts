/**
 * Rebuilds the search index (search_doc) from the record tables, to repair drift. Safe to run while the app is
 * up: each batch share-locks its rows.
 * DATABASE_URL=… npm run search:reindex               for every type
 * DATABASE_URL=… npm run search:reindex -- <type>     for one type (uuid)
 */
import { pgClient } from "@/lib/db/client";
import { reindexSearch } from "@/lib/core/search/sync";

async function main() {
  const typeId = process.argv[2];
  const done = await reindexSearch(typeId ? { typeId } : {});
  for (const t of done) console.log(`reindexed type ${t.typeId}: ${t.records} record(s) visited`);
  await pgClient().end({ timeout: 5 });
}

main().catch((e) => { console.error(e); process.exit(1); });
