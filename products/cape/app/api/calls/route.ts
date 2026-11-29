import { clampLimit } from "@codefox/shared/list/params.ts";
import { consoleUser } from "@/lib/agent/api";
import { listCalls } from "@/lib/calls/query";
import { reportingZone } from "@/lib/reports/reporting-zone";

export const dynamic = "force-dynamic";

export async function GET(req: Request) {
  const user = await consoleUser(req, false);
  if (user instanceof Response) return user;
  const params = new URL(req.url).searchParams;
  // 200 is `listCalls`' own cap.
  const limit = clampLimit(params.get("limit"), { fallback: 50, max: 200 });
  // `query`: words the row already shows (number, contact, line, client, agent); see `listCalls`.
  const query = params.get("query")?.trim().slice(0, 100) || undefined;
  // `zone`: the centre's reporting zone, so the list's "today" and "this week" are the centre's days (plan 02 P2).
  return Response.json({ calls: await listCalls(user, limit, query), zone: await reportingZone() },
    { headers: { "cache-control": "no-store" } });
}
