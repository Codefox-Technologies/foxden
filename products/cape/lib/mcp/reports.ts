import { z } from "zod/v3";
import * as accessLog from "@/app/api/admin/access-log/route";
import * as unresolved from "@/app/api/admin/unresolved/route";
import * as reports from "@/app/api/reports/route";
import * as exportCsv from "@/app/api/reports/export.csv/route";
import { PHONE } from "@/lib/place-names";
import { READ, tool } from "./define";

const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const PATH_ID = /^[A-Za-z0-9_]{1,64}$/;
// ponytail: `lib/reports/request.ts`'s query, which it keeps private; the route parses the same fields and says which is wrong.
const reportQuery = z.object({
  range: z.enum(["today", "yesterday", "week", "last-week", "month", "custom"]).optional().describe("today (default), yesterday, week (this week), last-week, month (this month) or custom (with from and to)."),
  from: day.optional().describe("YYYY-MM-DD, custom range only (at most 400 days)."), to: day.optional().describe("YYYY-MM-DD, custom range only."),
  line: z.string().regex(PATH_ID).optional().describe("Narrow to one of your team's numbers (a number id, from list_numbers)."),
  queue: z.string().regex(PATH_ID).optional().describe("Narrow to one queue."),
  campaign: z.string().regex(PATH_ID).optional().describe("Narrow the outbound section to one campaign."),
  agent: z.string().regex(PATH_ID).optional().describe("Narrow the outbound section to one agent."),
  section: z.enum(["outbound"]).optional().describe("`outbound`: the outbound section alone."),
  person: z.string().regex(/^(me|[A-Za-z0-9_]{1,64})$/).optional().describe("`me` or a user id: that one person's own figures instead of the team's. An agent always gets `me` and may name nobody else."),
});

/** Reports and the record: the figures, their export, and the access log. */
export const reportTools = [
  tool({ name: "get_report", title: "Statistics", screen: "/reports", route: reports, method: "GET", path: "/api/reports", query: reportQuery, hints: READ,
    description: "Statistics for a period, as the Statistics page shows them. An agent gets only their own figures (kind: person: calls taken, time on calls, on hold and after calls, callbacks done, and the calls they made). A team lead or a manager gets the team's (kind: team: incoming calls answered and missed, waits, answered in time, how calls ended, calls made, each person's figures), or one person's with person. Kept in the Activity log." }),
  tool({ name: "export_report_csv", title: "Export statistics as CSV", screen: "/reports", route: exportCsv, method: "GET", path: "/api/reports/export.csv", query: reportQuery.omit({ person: true }), hints: READ,
    description: "The statistics as CSV text: one row per 15-minute slot × number × queue, or with section=outbound one per day × agent × campaign × outcome. Kept in the Activity log." }),
  tool({ name: "get_access_log", title: "Activity log", screen: "/admin/access-log", route: accessLog, method: "GET", path: "/api/admin/access-log", hints: READ,
    query: z.object({ before: z.string().regex(/^[1-9]\d{0,18}$/).optional().describe("The `next` cursor of the previous page."), limit: z.number().int().min(1).max(200).optional() }),
    description: "Settings → Activity log: every recording play, call-detail view and manager or team lead change, newest first. Rows written through MCP carry the user agent `cape-mcp/<key id>`." }),
  tool({ name: "list_unresolved_executions", title: "Unresolved executions", screen: "/admin", route: unresolved, method: "GET", path: "/api/admin/unresolved", hints: READ,
    query: z.object({ disposition: z.enum(["all"]).optional().describe("`all` includes closed records."), limit: z.number().int().min(1).max(500).optional() }),
    description: `Phone-provider commands whose outcome ${PHONE} could not confirm, for a manager to reconcile.` }),
];
