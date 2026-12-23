import { runMoveToLibraryCli } from "@codefox/shared/storage/move-to-library.ts";
import { env } from "@/lib/config/env";

async function move() {
  return runMoveToLibraryCli({ app: "sechura", dir: env().STORAGE_DIR, env: process.env, argv: process.argv.slice(2) });
}

move().then((code) => process.exit(code), (error) => {
  console.error(error);
  process.exit(1);
});
