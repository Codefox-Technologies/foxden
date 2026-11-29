import { env } from "@/lib/config/env";
import { getDb } from "@/lib/db/client";
import { alertText, alertThresholds, opsAlerts } from "@/lib/ops/alerts";
import { fetchCollabAck, readOpsMetrics } from "@/lib/ops/metrics";

export const dynamic = "force-dynamic";

/**
 * What is measured (design §15.5) and the thresholds it crosses: JSON with the metrics, the thresholds
 * and the alerts, or with `?format=text` the alerts alone, one `<key>: <message>` line each and nothing
 * when all is well, which is what `deploy/monitor.sh` reads every minute from 127.0.0.1.
 *
 * NOT for the public edge: no session is read, and the counts are the whole install's. The vhost
 * (deploy/nginx-library.conf) answers `/api/ops/` only to the box, and the
 * deploy's edge probe proves it; an install behind another proxy keeps it there too.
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
