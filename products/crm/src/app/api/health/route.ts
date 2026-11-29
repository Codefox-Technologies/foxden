import { dbHealth } from "@codefox/shared/http/health.ts";
import { readBuildStamp } from "@codefox/shared/updates/build-stamp.ts";
import { db } from "@/db/client";
import { getSettings } from "@/modules/settings/registry";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// The commit this image was built from (`GIT_SHA` build-arg, see the Dockerfile
// + crm-deploy.yml), surfaced as `version` so the foxden CLI can answer "which
// version is live" without inspecting image tags. `null` on an unstamped
// local/dev build. The decision, the body shape and what parses it are
// `@codefox/shared/http/health.ts`, which Admin and Culpeo answer with too.
//
// `build`, `release` and `builtAt` are the same build said the way a person
// reads it (`BUILD_NUMBER`, `APP_VERSION`, `BUILD_TIME`), through the suite's one
// reader. Read per request so the answer is the running process's.

// The probe is the deploy gate: the updater rolls a release back when this
// fails. It reads the configuration rather than `SELECT 1`, so an image whose
// settings read cannot run — a missing table, a broken query — never passes it.
// `getSettings` falls back on a bad row, which is a page's concern, not this one.
export function GET(): Promise<Response> {
  const stamp = readBuildStamp(process.env);
  return dbHealth(() => getSettings(db), stamp.version, { stamp });
}
