/**
 * Moves this product's old files off its volume into Library, so nothing
 * is left behind and the volume can be retired. Run on the box, from the product's directory, once it is linked to
 * Library (`foxden link set`):
 *
 *   docker compose -f docker-compose.deploy.yml exec -T worker npx tsx scripts/move-files-to-library.ts            # copy, keep the volume
 *   docker compose -f docker-compose.deploy.yml exec -T worker npx tsx scripts/move-files-to-library.ts --verify   # check only
 *   docker compose -f docker-compose.deploy.yml exec -T worker npx tsx scripts/move-files-to-library.ts --delete   # copy, then remove what Library proved it holds
 *
 * Exit 0 means every file is in Library whole (with --delete: and the volume holds no files); 1 lists what is still
 * only on the volume; 2 means the product is not linked. The work is the suite's
 * (`@codefox/shared/storage/move-to-library.ts`); this file names only the product and its directory.
 */
import { runMoveToLibraryCli } from "@codefox/shared/storage/move-to-library.ts";
import { config } from "@/lib/config";

runMoveToLibraryCli({ app: "communications", dir: config().STORAGE_DIR, env: process.env, argv: process.argv.slice(2) }).then(
  (code) => process.exit(code),
  (err) => {
    console.error(err);
    process.exit(1);
  },
);
