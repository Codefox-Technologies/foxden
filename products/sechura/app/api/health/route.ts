import { dbHealth } from "@codefox/shared/http/health.ts";
import { readBuildStamp } from "@codefox/shared/updates/build-stamp.ts";
import { env } from "@/lib/config/env";
import { requestHostOf } from "@/lib/portal/auth/request";
import { pgClient } from "@/lib/db/client";

export const dynamic = "force-dynamic";

/**
 * The updater's health gate: `version` must be the commit this image was built from. Read-only, so a new build
 * passes it while still fenced.
 */
export async function GET(request: Request): Promise<Response> {
  // The main site, CLI loopback probe and updater can read the build stamp.
  // A custom portal domain must never serve it.
  const base = new URL(env().BASE_URL).host;
  const allowed = (host: string | null) =>
    host === base || host === "app:3000" || host === "sechura-app-1:3000" || /^127\.0\.0\.1:\d+$/.test(host ?? "");
  const direct = request.headers.get("host")?.toLowerCase();
  if ((direct && !allowed(direct)) || !allowed(requestHostOf(request.headers, request.url))) {
    return new Response(null, { status: 404 });
  }
  const stamp = readBuildStamp(process.env);
  return dbHealth(() => pgClient()`SELECT 1`, stamp.version, { stamp });
}
