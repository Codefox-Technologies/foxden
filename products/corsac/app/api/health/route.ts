import { dbHealth } from "@codefox/shared/http/health.ts";
import { readBuildStamp } from "@codefox/shared/updates/build-stamp.ts";
import { and, count, eq, lte, or, sql as dsql } from "drizzle-orm";
import { aiReady } from "@/lib/ai/client";
import { db } from "@/lib/db/client";
import { artifactRevisions, jobOutbox } from "@/lib/db/schema";
import { ensureSealCertificate, sealKeyDecrypts } from "@/lib/seal/certs";
import { filesReachable, libraryState } from "@/lib/storage";

/**
 * `jobs` is the due backlog: running, plus pending whose run_at has arrived. Scheduled-future jobs are left
 * out, or the hourly sweeps would keep it at 1 or more forever.
 * `failed` is the ordinary mid-backoff state, so it can be non-zero for a day and a half while nothing is
 * wrong. `dead` is terminal: deploy/healthcheck.sh pages on `jobsDead`. The smoke test needs `jobsFailed` to
 * tell a failed job from a genuine drain.
 * `secretOk` decrypts the active seal key, so a wrong APP_SECRET is distinguishable from the other reasons
 * `sealCert` goes false.
 * `ai.configured` reads Admin's cached status, no spend, and says no origin, model or secret. It is not part
 * of `ok`: unconfigured is an ordinary state.
 * `filesReachable` is not part of `ok`: a Library that is down must not roll a Corsac update back or hold its
 * start. deploy/healthcheck.sh pages on it instead.
 * Returns 503 until `ok`, so `curl -f` wait loops block on real readiness. A 503 still names every check,
 * because deploy/healthcheck.sh reads them off it.
 */
export function GET(): Promise<Response> {
  // `version` is the GIT_SHA stamped at build, null on a local build. `foxden status` compares it with the TAG
  // pinned in .env.
  const stamp = readBuildStamp(process.env);
  return dbHealth(() => db.execute(dsql`select 1`), stamp.version, {
    stamp,
    // AI is not asked then, so it is not said.
    unavailable: () => ({ db: false, sealCert: false, secretOk: false, jobs: 0, jobsDead: 0, jobsFailed: 0, artifacts: 0 }),
    extra: async () => {
      let sealCert = false;
      let secretOk = false;
      let jobs = 0;
      let jobsDead = 0;
      let jobsFailed = 0;
      let artifacts = 0;
      try {
        sealCert = Boolean((await ensureSealCertificate(db)).fingerprintSha256);
      } catch {
        // Cert generation/read failed: reported as sealCert:false below.
      }
      try {
        secretOk = await sealKeyDecrypts(db);
      } catch {
        // Row unreadable: reported as secretOk:false below.
      }
      try {
        const [row] = await db
          .select({ n: count() })
          .from(jobOutbox)
          .where(
            or(
              eq(jobOutbox.status, "running"),
              and(eq(jobOutbox.status, "pending"), lte(jobOutbox.runAt, dsql`now()`)),
            ),
          );
        jobs = row?.n ?? 0;
        const [dead] = await db
          .select({ n: count() })
          .from(jobOutbox)
          .where(eq(jobOutbox.status, "dead"));
        jobsDead = dead?.n ?? 0;
        const [failed] = await db
          .select({ n: count() })
          .from(jobOutbox)
          .where(eq(jobOutbox.status, "failed"));
        jobsFailed = failed?.n ?? 0;
        const [arts] = await db.select({ n: count() }).from(artifactRevisions);
        artifacts = arts?.n ?? 0;
      } catch {
        // Outbox table missing (migrations not applied): sealCert already fails, so ok is false.
      }
      return {
        db: true, sealCert, secretOk, jobs, jobsDead, jobsFailed, artifacts,
        filesReachable: await filesReachable(),
        library: (await libraryState()) ?? "not linked",
        ai: { configured: await aiReady("fast") },
      };
    },
    // secretOk is deliberately not part of `ok`: `ensureSealCertificate` decrypts the same row, so a wrong secret
    // already turns sealCert false. This only names the cause.
    ready: (fields) => fields.sealCert === true,
  });
}
