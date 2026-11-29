import { dbHealth } from "@codefox/shared/http/health";
import { dbConfigured, getDb } from "@/lib/db";
import { readBuildStamp } from "@codefox/shared/updates/build-stamp";
import { admissionMode, signInManagedBy } from "@/lib/deployment";

export const dynamic = "force-dynamic";

/**
 * Liveness/readiness probe for container healthchecks. No auth (exempted in
 * middleware) so an orchestrator can hit it. The suite's one readiness answer
 * (`packages/shared/src/http/health.ts`): 200 once the database answers a
 * `select 1`, `{ok:false,version}` at 503 when it does not (it used to say ok
 * without asking). With no DATABASE_URL (the in-memory fallback) there is
 * nothing to ask, so it answers 200 as before. `db` reflects whether a real
 * database is configured (vs. the in-memory fallback).
 *
 * `version` is the git SHA stamped into the image at build (`GIT_SHA` build-arg,
 * see the Dockerfile + arctic-deploy.yml). It is how a self-hosted / white-label
 * install proves parity: this SHA is the exact commit its image was built from,
 * so it can be diffed against `main`'s latest release. `null` on a local/dev
 * build that was not stamped. Nothing mechanical may switch to the two fields
 * beside it — `foxden`'s manifests and the deploy health gate read `version`,
 * and only a SHA can be compared against a registry.
 *
 * `build` and `builtAt` are the same build said in a way a person can read:
 * a number that only goes up, and when it was built. See packages/shared/src/updates/build-stamp.ts.
 *
 * `admission` is `ARCTIC_ADMISSION` as this process reads it (`members` or
 * `open`). Foxden Cloud reads it before vouching for anyone but an instance's
 * owner, so an image that predates the gate, or a box that turned it off,
 * keeps its door shut to everyone else. Keep `version` the only key of that
 * name: the updater's health-wait pulls it out with a greedy pattern.
 *
 * `signInManaged` says whether `ARCTIC_SIGN_IN_MANAGED_BY` locks this box's
 * sign-in fields to an outside manager. Cloud refuses to change a box's
 * sign-in when the field is absent (an image too old to lock them) and checks
 * it reads `true` once it has.
 */
export function GET(): Promise<Response> {
  const stamp = readBuildStamp(process.env);
  return dbHealth(
    async () => {
      const db = getDb();
      if (db) await db`select 1`;
    },
    stamp.version,
    {
      stamp,
      extra: () => ({
        db: dbConfigured(),
        admission: admissionMode(),
        signInManaged: Boolean(signInManagedBy()),
      }),
    },
  );
}
