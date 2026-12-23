import { dbHealth } from "@codefox/shared/http/health.ts";
import { readBuildStamp } from "@codefox/shared/updates/build-stamp.ts";
import { pgClient } from "@/lib/db/client";

export const dynamic = "force-dynamic";

/**
 * The updater's health gate reads `{ok, version}`: 200, or 503 with no error text. `build`, `release` and
 * `builtAt` are for people; nothing compares them.
 */
export function GET(): Promise<Response> {
  const stamp = readBuildStamp(process.env);
  return dbHealth(() => pgClient()`SELECT 1`, stamp.version, { stamp });
}
