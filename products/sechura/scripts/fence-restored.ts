/**
 * The updater's restore hook (UPDATER_RESTORE_HOOK): run in the restored previous build after a rollback put
 * the database back, with the maintenance fence still up. A non-zero exit keeps the fence up.
 * docker compose exec -T app npm run --silent fence:restored
 */
import { pgClient } from "@/lib/db/client";
import { rotateAllStreams } from "@/lib/ops/fence/restore";

rotateAllStreams()
  .then(async (ids) => {
    console.log(`rotated the live stream of ${ids.length} workspace(s)`);
    await pgClient().end({ timeout: 5 });
  })
  .catch((e) => {
    console.error(`could not rotate the live streams: ${(e as Error).message}`);
    process.exit(1);
  });
