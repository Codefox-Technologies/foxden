/**
 * Moves this product's old files off its volume into Library, so nothing
 * is left behind and the volume can be retired. Run on the box, from the product's directory, once it is linked to
 * Library (`foxden link set`):
 *
 *   docker compose -f docker-compose.deploy.yml exec -T app npx tsx scripts/move-files-to-library.ts            # copy, keep the volume
 *   docker compose -f docker-compose.deploy.yml exec -T app npx tsx scripts/move-files-to-library.ts --verify   # check only
 *   docker compose -f docker-compose.deploy.yml exec -T app npx tsx scripts/move-files-to-library.ts --delete   # copy, then remove what Library proved it holds
 *
 * Exit 0 means every file is in Library whole (with --delete: and the volume holds no files); 1 lists what is still
 * only on the volume; 2 means the product is not linked. The work is the suite's
 * (`@codefox/shared/storage/move-to-library.ts`); this file names only the product and its directory.
 */
import { runMoveToLibraryCli } from "@codefox/shared/storage/move-to-library.ts";
import { objectStoreTarget } from "@codefox/shared/storage/product.ts";
import { proposalsDir } from "@/config/env";
import { closeDb, db } from "@/db/client";
import { rekeyUnkeyedUploads } from "@/modules/client-record/rekey-uploads";

async function main(): Promise<number> {
  const argv = process.argv.slice(2);
  // Fennec alone kept uploads whose names are not store keys; give them valid ones first, so the move leaves none.
  if (!argv.includes("--verify") && objectStoreTarget("fennec", process.env).kind === "library") {
    const { rekeyed, missing } = await rekeyUnkeyedUploads(db);
    for (const r of rekeyed) console.log(`fennec: renamed ${r.from} -> ${r.to}`);
    for (const m of missing) console.log(`fennec: a row names ${m}, which is not on the volume`);
  }
  return runMoveToLibraryCli({ app: "fennec", dir: proposalsDir(), env: process.env, argv });
}

main().then(
  async (code) => {
    await closeDb();
    process.exit(code);
  },
  async (err) => {
    console.error(err);
    await closeDb();
    process.exit(1);
  },
);
