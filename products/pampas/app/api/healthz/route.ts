import { dbHealth } from "@codefox/shared/http/health.ts";
import { readBuildStamp } from "@codefox/shared/updates/build-stamp.ts";
import { db, sql } from "@/lib/db/client";
import { env } from "@/lib/config/env";
import { aiConfigured } from "@/lib/ai/client";
import { INSTANCE_DRAFTS_TOTAL_BYTES, unsubmittedUploadBytes } from "@/lib/uploads/quotas";

export const dynamic = "force-dynamic";

export async function GET(): Promise<Response> {
  const e = env();
  const stamp = readBuildStamp(process.env);
  // Build provenance: the git SHA stamped into the image at build (GIT_SHA
  // build-arg, see the Dockerfile + pampas-deploy.yml). null on an unstamped
  // local/dev build. The body's contract is `packages/shared/src/http/health.ts`:
  // a failed query is `{ok:false,version}` at 503, never the error's text.
  // `build`, `release` and `builtAt` ride beside it (the suite's build stamp).
  return dbHealth(() => sql`SELECT 1`, stamp.version, {
    stamp,
    extra: async () => {
      const [{ pending }] = await sql<{ pending: number }[]>`SELECT count(*)::int AS pending FROM job_outbox WHERE status IN ('pending','running') AND run_at <= now()`;
      const [{ dead }] = await sql<{ dead: number }[]>`SELECT count(*)::int AS dead FROM job_outbox WHERE status = 'dead'`;
      const [{ migrations }] = await sql<{ migrations: number }[]>`SELECT count(*)::int AS migrations FROM schema_migrations`;
      // §10: instance-wide unsubmitted-upload usage; warn at 80% of the ceiling.
      const draftBytes = await unsubmittedUploadBytes(db);
      const uploads = { draftBytes, limit: INSTANCE_DRAFTS_TOTAL_BYTES, warn: draftBytes >= INSTANCE_DRAFTS_TOTAL_BYTES * 0.8 };
      // AI is Codefox Admin's: configured = connected to its gateway. The model
      // behind each tier is Admin's routing, so there is none to report here.
      const ai = { configured: aiConfigured() };
      // §10: an unset BACKUP_RCLONE_REMOTE means backups never leave the box.
      const backup = { offbox: Boolean(e.BACKUP_RCLONE_REMOTE) };
      // No `setupPending`: whether anyone has set this instance up is not the
      // public's to know (a claimable first boot was a scanner's signal; Cape's rule).
      return { migrations, jobs: pending, jobsDead: dead, uploads, ai, backup, formsOrigin: e.FORMS_ORIGIN, emailBackend: e.EMAIL_BACKEND };
    },
  });
}
