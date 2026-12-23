import { dbHealth } from "@codefox/shared/http/health.ts";
import { readBuildStamp } from "@codefox/shared/updates/build-stamp.ts";
import { env } from "@/lib/config/env";
import { configuredDriver } from "@/lib/driver";
import { currentProvider, envManagesTelnyx, providerConfigPending, readProviderRow } from "@/lib/config/provider";
import { sql } from "@/lib/db/client";
import { storageVolumeProblem } from "@/lib/worker/storage";

export const dynamic = "force-dynamic";

/**
 * `version` is the commit, so `foxden update` can tell whether the new build is live. `driver` is null when no phone network
 * is configured; the credentials themselves are never reported. `providerConfigPending`: an account saved in Settings →
 * Provider that the engine is not running on yet, as it binds at boot only.
 */
export async function GET(): Promise<Response> {
  const e = env();
  const stamp = readBuildStamp(process.env);
  // The error's text is never in the 503 body: it is not the public's to read.
  return dbHealth(() => sql`SELECT 1`, stamp.version, {
    stamp,
    extra: async () => {
      const [{ migrations }] = await sql<{ migrations: number }[]>`SELECT count(*)::int AS migrations FROM schema_migrations`;
      const [{ pending }] = await sql<{ pending: number }[]>`SELECT count(*)::int AS pending FROM job_outbox WHERE status IN ('pending','running') AND run_at <= now()`;
      const [{ dead }] = await sql<{ dead: number }[]>`SELECT count(*)::int AS dead FROM job_outbox WHERE status = 'dead'`;
      // With neither, the engine has not started, which is not a fault, so they are reported, not asserted.
      const [engine] = await sql<{ epoch: number }[]>`SELECT epoch FROM engine_leases WHERE state = 'active'`;
      const [executor] = await sql<{ epoch: number }[]>`SELECT epoch FROM executor_leases WHERE state = 'active'`;
      // Calls not yet ended. The deploy workflow refuses to roll while this is above zero.
      const [{ live }] = await sql<{ live: number }[]>`SELECT count(*)::int AS live FROM interactions WHERE state = 'live'`;
      const backup = { offbox: Boolean(e.BACKUP_RCLONE_REMOTE) };
      // False when STORAGE_DIR is not the recordings volume (no sentinel: most likely not mounted) or cannot be written.
      // The engine refuses to start in production then; this is how an operator reads why.
      const storage = { volume: (await storageVolumeProblem(e.STORAGE_DIR)) === null };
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
        // No `setupPending`; whether anyone has set this instance up is not the public's to know.
      };
    },
  });
}
