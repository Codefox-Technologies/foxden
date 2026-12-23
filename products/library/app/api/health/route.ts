import { dbHealth } from "@codefox/shared/http/health.ts";
import { readBuildStamp } from "@codefox/shared/updates/build-stamp.ts";
import { sql } from "drizzle-orm";
import { getDb } from "@/lib/db/client";

export const dynamic = "force-dynamic";

/**
 * The updater and the collab service compare `version`, the commit this build was made from. `build`,
 * `release` and `builtAt` are for people; nothing compares them.
 */
export function GET(): Promise<Response> {
  const stamp = readBuildStamp(process.env);
  return dbHealth(() => getDb().execute(sql`SELECT 1`), stamp.version, { stamp });
}
