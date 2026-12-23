import { dbHealth } from "@codefox/shared/http/health.ts";
import { readBuildStamp } from "@codefox/shared/updates/build-stamp.ts";
import { db } from "@/db/client";
import { getSettings } from "@/modules/settings/registry";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// `version` is `GIT_SHA`, null on an unstamped local build; the foxden CLI reads it. The body shape is
// `@codefox/shared/http/health.ts`. Read per request so the answer is the running process's.

// The deploy gate: the updater rolls a release back when this fails. It reads the configuration rather
// than `SELECT 1`, so an image whose settings read cannot run never passes.
export function GET(): Promise<Response> {
  const stamp = readBuildStamp(process.env);
  return dbHealth(() => getSettings(db), stamp.version, { stamp });
}
