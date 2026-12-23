import { dbHealth } from "@codefox/shared/http/health";
import { dbConfigured, getDb } from "@/lib/db";
import { readBuildStamp } from "@codefox/shared/updates/build-stamp";
import { admissionMode, signInManagedBy } from "@/lib/deployment";

export const dynamic = "force-dynamic";

/**
 * `version` is the image's git SHA. `foxden`'s manifests and the deploy health gate compare it, so keep it a
 * SHA and the only key of that name: the updater pulls it out with a greedy pattern. `build` and `builtAt` are
 * for people only.
 * Foxden Cloud reads `admission` before vouching for anyone but an instance's owner, and refuses to change a
 * box's sign-in unless `signInManaged` is present, so an absent field means an image too old to be safe.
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
