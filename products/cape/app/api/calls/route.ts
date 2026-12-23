import { clampLimit } from "@codefox/shared/list/params.ts";
import { consoleUser } from "@/lib/agent/api";
import { canLead } from "@/lib/auth/roles";
import { callAgents, countCalls, listCalls } from "@/lib/calls/query";
import { parseCallFilters } from "@/lib/calls/list-filters";
import { reportingZone } from "@/lib/reports/reporting-zone";

export const dynamic = "force-dynamic";

/** `agent` is a lead's and an admin's filter only. `zone` is the centre's reporting zone, never the browser's. */
export async function GET(req: Request) {
  const user = await consoleUser(req, false);
  if (user instanceof Response) return user;
  const params = new URL(req.url).searchParams;
  const limit = clampLimit(params.get("limit"), { fallback: 50, max: 200 });
  const page = clampLimit(params.get("page"), { fallback: 1, max: 100_000 });
  const lead = canLead(user);
  const { agent, ...rest } = parseCallFilters(params);
  const filters = lead && agent ? { ...rest, agent } : rest;
  const zone = await reportingZone();
  const [calls, counts, agents] = await Promise.all([listCalls(user, limit, undefined, { filters, zone, offset: (page - 1) * limit }),
    countCalls(user, filters, zone), lead ? callAgents() : null]);
  return Response.json({ calls, total: counts.total, counts: counts.byResult, page, limit, zone, ...(agents ? { agents } : {}) },
    { headers: { "cache-control": "no-store" } });
}
