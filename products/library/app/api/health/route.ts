import { dbHealth } from "@codefox/shared/http/health.ts";
import { readBuildStamp } from "@codefox/shared/updates/build-stamp.ts";
import { sql } from "drizzle-orm";
import { getDb } from "@/lib/db/client";

export const dynamic = "force-dynamic";

/**
 * What the updater's health gate and `foxden` read: `{ok, version}` with the commit this build was
 * made from, once the database answers (the shared contract in `packages/shared/src/http/health.ts`).
 * The collab service waits for this to report its own commit before it serves editors (§15.2).
 * `build`, `release` and `builtAt` ride beside it for people (`updates/build-stamp.ts`); nothing compares them.
 */
export function GET(): Promise<Response> {
  const stamp = readBuildStamp(process.env);
  return dbHealth(() => getDb().execute(sql`SELECT 1`), stamp.version, { stamp });
}
