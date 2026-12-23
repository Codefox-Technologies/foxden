import { env } from "@/lib/config/env";
import { getDb } from "@/lib/db/client";
import { alertText, alertThresholds, opsAlerts } from "@/lib/ops/alerts";
import { fetchCollabAck, readOpsMetrics } from "@/lib/ops/metrics";

export const dynamic = "force-dynamic";

/**
 * NOT for the public edge: no session is read, and the counts are the whole install's.
 * deploy/nginx-library.conf answers `/api/ops/` only to the box; an install behind another proxy must do
 * the same. `?format=text` gives one `<key>: <message>` line per alert, which deploy/monitor.sh reads.
 */
export async function GET(request: Request): Promise<Response> {
  const e = env();
  const metrics = await readOpsMetrics(getDb(), await fetchCollabAck(e.COLLAB_METRICS_URL));
  const thresholds = alertThresholds(e);
  const alerts = opsAlerts(metrics, thresholds);
  const headers = { "cache-control": "no-store" };
  if (new URL(request.url).searchParams.get("format") === "text") {
    return new Response(alertText(alerts), { headers: { ...headers, "content-type": "text/plain; charset=utf-8" } });
  }
  return Response.json({ metrics, thresholds, alerts }, { headers });
}
