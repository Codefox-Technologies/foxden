import { dbHealth } from "@codefox/shared/http/health.ts";
import { readBuildStamp } from "@codefox/shared/updates/build-stamp.ts";
import { and, count, eq, lte, or, sql as dsql } from "drizzle-orm";
import { aiReady } from "@/lib/ai/client";
import { db } from "@/lib/db/client";
import { artifactRevisions, jobOutbox } from "@/lib/db/schema";
import { ensureSealCertificate, sealKeyDecrypts } from "@/lib/seal/certs";
import { filesReachable, libraryState } from "@/lib/storage";

/**
 * Health check (spec §12.10): proves the DB is reachable, the instance
 * seal certificate exists (generated lazily on the first call after
 * migrations — first boot), and reports the undrained DUE backlog —
 * running jobs plus pending jobs whose run_at has arrived — so the smoke
 * test can wait for the worker to drain them. Scheduled-future jobs are
 * deliberately excluded: the worker seeds hourly sweeps (directlink.reap)
 * with run_at an hour out, and counting those would make `jobs` read ≥ 1
 * forever even though nothing is undrained.
 * `jobsDead` and `jobsFailed` split what used to be one counter, because
 * they are different questions. `failed` is the ORDINARY mid-backoff state
 * (failJob sets it whenever attempts < max_attempts, with run_at pushed
 * out 2^attempts minutes), so a single seal.timestamp retrying across its
 * 11-attempt / ~24-34h window makes it non-zero for a day and a half while
 * nothing is wrong — un-alertable. `dead` is terminal: nothing clears it
 * but an operator's retry, so `jobsDead > 0` is a real "a job gave up and
 * nobody was told" signal and is what deploy/healthcheck.sh pages on.
 * Both are still reported, because a failed job leaves pending+running at
 * 0 and the smoke test needs to tell that from a genuine drain.
 * `artifacts` counts artifact_revisions rows — the smoke test's proof that
 * the worker really sealed (spec §12.10).
 * `secretOk` round-trip decrypts the active seal key, so a wrong
 * APP_SECRET is distinguishable from every other reason `sealCert` goes
 * false — missing migrations, unreachable table, failed keygen — which
 * otherwise share one symptom and no common fix.
 *
 * `ai.configured` is whether Admin's gateway would serve a Corsac call now
 * (`aiReady`: connected, and Admin holds a key for the model it routes Corsac's
 * calls to), the same test the builder uses to offer the invite suggestion.
 * Connected alone said true on a fresh Admin with no AI key. It
 * reads Admin's status, which is no spend and cached 30 s, and nothing more: no
 * origin, no model, no secret. It is NOT part of `ok`:
 * unconfigured is the ordinary self-hosted state, not a fault. It exists so
 * "the suggestion button is missing" has an answer that is not a shell on the
 * box; whether calls actually succeed is in the `[ai]` log lines.
 *
 * `filesReachable` is whether the file store answers (lib/storage: Vulpes
 * Library, when the box links the two). Like `ai`, it is NOT part of `ok`: a
 * Library that is down must not roll a Corsac update back or hold its start.
 * deploy/healthcheck.sh pages on it instead, since uploads fail and signers
 * cannot see what they sign while it is false. `library` names that store:
 * `reachable` or `unreachable` while Corsac keeps its files in Library, `not
 * linked` while they are on its own disk. Both read one cached probe that
 * answers from memory (lib/storage), so neither holds this answer up.
 *
 * Returns 503 until `ok` so `curl -f` wait loops block on real readiness.
 * The body is the shared contract (`packages/shared/src/http/health.ts`); a
 * 503 still names every check (`db`, `sealCert`, `secretOk`), because
 * deploy/healthcheck.sh reads them off it.
 */
export function GET(): Promise<Response> {
  // `version` is the GIT_SHA stamped into the image at build (Dockerfile);
  // null on a local build. `foxden status` reads it to say whether the
  // served commit matches the TAG pinned in .env. `build`, `release` and
  // `builtAt` ride beside it (the suite's build stamp, for the update banner).
  const stamp = readBuildStamp(process.env);
  return dbHealth(() => db.execute(dsql`select 1`), stamp.version, {
    stamp,
    // DB unreachable: every check reads false, as it always has. AI is not asked then, so it is not said.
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
        // Outbox table missing (migrations not applied): sealCert already
        // fails in that case, so ok is false and the caller retries.
      }
      return {
        db: true, sealCert, secretOk, jobs, jobsDead, jobsFailed, artifacts,
        filesReachable: await filesReachable(),
        library: (await libraryState()) ?? "not linked",
        ai: { configured: await aiReady("fast") },
      };
    },
    // secretOk is deliberately NOT folded into `ok`, and folding it in would
    // change no outcome anyway. `ensureSealCertificate` decrypts the row it
    // returns (toSealCert), so a secret that cannot open the seal key already
    // drives sealCert false and this endpoint already 503s. secretOk adds the
    // cause, not the alarm. Adding it to `ok` would only widen what can 503 the
    // smoke test and every `curl -f` wait loop, for no signal that is not
    // already there.
    ready: (fields) => fields.sealCert === true,
  });
}
