/**
 * Moves this product's old files off its volume into Library. Run on the box, from the product's directory, once it
 * is linked to Library (`foxden link set`):
 *
 *   docker compose -f docker-compose.deploy.yml exec -T worker npx tsx scripts/move-files-to-library.ts            # copy, keep the volume
 *   ... --verify   # check only
 *   ... --delete   # copy, then remove what Library proved it holds
 *
 * Exit 0 means every file is in Library whole (with --delete: and the volume holds no files); 1 lists what is still
 * only on the volume; 2 means the product is not linked.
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
