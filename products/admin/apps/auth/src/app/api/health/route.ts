import { sql as dsql } from "drizzle-orm";
import { dbHealth } from "@codefox/shared/http/health.ts";
import { readBuildStamp } from "@codefox/shared/updates/build-stamp.ts";
import { db } from "@/db/client";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * Readiness: `SELECT 1` and a boolean. Reachable without authentication, so no row counts and no identifiers.
 * `version` is the short git sha (GIT_SHA build-arg) the foxden CLI and the updater read; `null` on an
 * unstamped build.
 */
export function GET(): Promise<Response> {
  const stamp = readBuildStamp(process.env);
  return dbHealth(() => db.execute(dsql`SELECT 1`), stamp.version, { stamp });
}
