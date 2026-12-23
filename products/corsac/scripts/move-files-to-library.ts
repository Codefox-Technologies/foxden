/**
 * Moves old files off this product's volume into Library. Run on the box, from the product's directory, once
 * it is linked (`foxden link set`):
 * docker compose -f compose.prod.yaml exec -T app npx tsx scripts/move-files-to-library.ts
 * (nothing) copies and keeps the volume; --verify only checks; --delete also removes what Library proved it
 * holds
 * Exit 0: every file is in Library whole. 1: lists what is still only on the volume. 2: the product is not
 * linked.
 */
import { runMoveToLibraryCli } from "@codefox/shared/storage/move-to-library.ts";
import { env } from "@/lib/config/env";

runMoveToLibraryCli({ app: "corsac", dir: env().STORAGE_DIR, env: process.env, argv: process.argv.slice(2) }).then(
  (code) => process.exit(code),
  (err) => {
    console.error(err);
    process.exit(1);
  },
);
