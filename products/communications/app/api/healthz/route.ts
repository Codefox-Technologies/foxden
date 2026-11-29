import { sql } from "drizzle-orm";
import { dbHealth } from "@codefox/shared/http/health.ts";
import { readBuildStamp } from "@codefox/shared/updates/build-stamp.ts";
import { aiClient } from "@/lib/ai/client";
import { getDatabase } from "@/lib/db/client";

export const dynamic = "force-dynamic";

// `version` is the commit the running image was built from (GIT_SHA build-arg,
// see the Dockerfile and communications-deploy.yml), so `foxden status`/`doctor`
// can see an image that silently did not roll; null on an unstamped local build.
// `build`, `release` and `builtAt` are the same build said the way a person reads it
// (`@codefox/shared/updates/build-stamp.ts`); nothing mechanical compares them.
// The decision, the body shape and what parses it are
// `@codefox/shared/http/health.ts`, which Admin and Fennec answer with too.
export async function GET(): Promise<Response> {
  const stamp = readBuildStamp(process.env);
  // Which backend aiClient() would serve from right now, never the key or
  // origin, so a blanked CODEFOX_AUTH_ORIGIN/CODEFOX_AUTH_FEED_SECRET pair
  // shows up as 'none' here instead of staying silent. Reported on a 503 too.
  const aiBackend = () => ({ aiBackend: aiClient().provider });
  return dbHealth(() => getDatabase().execute(sql`select 1`), stamp.version, { stamp, extra: aiBackend, unavailable: aiBackend });
}
