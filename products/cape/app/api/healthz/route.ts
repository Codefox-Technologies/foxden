import { dbHealth } from "@codefox/shared/http/health.ts";
import { readBuildStamp } from "@codefox/shared/updates/build-stamp.ts";
import { env } from "@/lib/config/env";
import { configuredDriver } from "@/lib/driver";
import { currentProvider, envManagesTelnyx, providerConfigPending, readProviderRow } from "@/lib/config/provider";
import { sql } from "@/lib/db/client";
import { storageVolumeProblem } from "@/lib/worker/storage";

export const dynamic = "force-dynamic";

/**
 * What the box, the foxden CLI and the updater sidecar ask this instance.
 *
 * `version` is the commit the image was built from, so `foxden update` can tell
 * whether the new build is actually live; `build`, `release` and `builtAt` are
 * the same build said for people (`updates/build-stamp.ts`), compared by nothing;
 * `driver` reports whether a phone
 * network is configured **at all**, which is the honest answer to "can this
 * instance place a call" and is `null` on every environment that has not been
 * given credentials. It never reports the credentials themselves.
 *
 * `providerConfigPending` (stage 6 B1): an account saved in Settings → Provider
 * that the engine is not running on yet — it binds at boot only, so a saved
 * change waits for its next restart. Always false when the environment holds
 * the account.
 */
export async function GET(): Promise<Response> {
  const e = env();
  const stamp = readBuildStamp(process.env);
  // The shared contract (`packages/shared/src/http/health.ts`): `{ok,version,...}` at 200 once the database answers,
  // `{ok:false,version}` at 503 if it or any query below throws. The error's text used to be the 503 body; it is not
  // the public's to read, and `version` now survives the failure.
  return dbHealth(() => sql`SELECT 1`, stamp.version, {
    stamp,
    extra: async () => {
      const [{ migrations }] = await sql<{ migrations: number }[]>`SELECT count(*)::int AS migrations FROM schema_migrations`;
      const [{ pending }] = await sql<{ pending: number }[]>`SELECT count(*)::int AS pending FROM job_outbox WHERE status IN ('pending','running') AND run_at <= now()`;
      const [{ dead }] = await sql<{ dead: number }[]>`SELECT count(*)::int AS dead FROM job_outbox WHERE status = 'dead'`;
      // The two facts an operator most needs and the contract most insists on:
      // who is allowed to write (`06` r2 GEN-1 `leaderEpoch`) and who is allowed
      // to send (`executorEpoch`). A deployment with neither is not broken; it
      // is a deployment that has not started its engine, so they are reported,
      // not asserted.
      const [engine] = await sql<{ epoch: number }[]>`SELECT epoch FROM engine_leases WHERE state = 'active'`;
      const [executor] = await sql<{ epoch: number }[]>`SELECT epoch FROM executor_leases WHERE state = 'active'`;
      // Stage 11 (D39): calls not yet ended. The deploy workflow refuses to roll while this is above zero.
      const [{ live }] = await sql<{ live: number }[]>`SELECT count(*)::int AS live FROM interactions WHERE state = 'live'`;
      // An unset BACKUP_RCLONE_REMOTE means backups never leave the box.
      const backup = { offbox: Boolean(e.BACKUP_RCLONE_REMOTE) };
      // Review F2 I6: false when STORAGE_DIR is not the recordings volume (no sentinel: most likely not mounted) or
      // cannot be written. The engine refuses to start in production then; this is how an operator reads why.
      const storage = { volume: (await storageVolumeProblem(e.STORAGE_DIR)) === null };
      // Next's own read of the account (the environment's, or the saved one) before `driver` asks whether it is complete.
      if (e.CAPE_VOICE_DRIVER === "telnyx") await currentProvider(e);
      const providerPending = !envManagesTelnyx(e) && providerConfigPending(await readProviderRow());
      return {
        migrations,
        jobs: pending,
        jobsDead: dead,
        engineEpoch: engine?.epoch ?? null,
        executorEpoch: executor?.epoch ?? null,
        liveCalls: live,
        driver: configuredDriver(e),
        providerConfigPending: providerPending,
        backup,
        storage,
        // Review I1 (security): no `setupPending`; whether anyone has set this instance up is not the public's to know.
      };
    },
  });
}
