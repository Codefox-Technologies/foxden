import { z } from "zod/v3";
import * as accessLog from "@/app/api/admin/access-log/route";
import * as signIn from "@/app/api/admin/sign-in/route";
import * as unresolved from "@/app/api/admin/unresolved/route";
import * as reports from "@/app/api/reports/route";
import * as exportCsv from "@/app/api/reports/export.csv/route";
import * as callQuality from "@/app/api/reports/call-quality/route";
import { QUALITY_MAX_DAYS } from "@/lib/calls/quality-read";
import { READ, tool } from "./define";

const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const PATH_ID = /^[A-Za-z0-9_]{1,64}$/;
// ponytail: `lib/reports/request.ts`'s query, which it keeps private; the route parses the same fields and says which is wrong.
const reportQuery = z.object({
  range: z.enum(["today", "week", "custom"]).optional().describe("today (default; leads and managers), week or custom (managers only)."),
  from: day.optional().describe("YYYY-MM-DD, custom range only (at most 400 days)."), to: day.optional().describe("YYYY-MM-DD, custom range only."),
  line: z.string().regex(PATH_ID).optional().describe("Narrow to one line (a number id, from list_numbers)."),
  queue: z.string().regex(PATH_ID).optional().describe("Narrow to one queue."),
  campaign: z.string().regex(PATH_ID).optional().describe("Narrow the outbound section to one campaign."),
  agent: z.string().regex(PATH_ID).optional().describe("Narrow the outbound section to one agent."),
  section: z.enum(["outbound"]).optional().describe("`outbound`: the outbound section alone."),
});

/** Reports and the record: the figures, their export, and the access log. */
export const reportTools = [
  tool({ name: "get_report", title: "Reports", screen: "/reports", route: reports, method: "GET", path: "/api/reports", query: reportQuery, hints: READ,
    description: "The centre's figures for its queues and lines (answered, abandoned, service level, waits) and the outbound section, every rate with its numerator and denominator. A lead sees today; the week and a custom range are a manager's. Access-logged." }),
  tool({ name: "export_report_csv", title: "Export a report as CSV", screen: "/reports", route: exportCsv, method: "GET", path: "/api/reports/export.csv", query: reportQuery, hints: READ,
    description: "The report as CSV text: one row per 15-minute slot × line × queue, or with section=outbound one per day × agent × campaign × outcome. Access-logged." }),
  tool({ name: "get_call_quality", title: "Call quality by provider", screen: "/reports", route: callQuality, method: "GET", path: "/api/reports/call-quality", hints: READ,
    query: z.object({ days: z.number().int().min(1).max(QUALITY_MAX_DAYS).optional().describe(`The last how many days (default 14, at most ${QUALITY_MAX_DAYS}).`) }),
    description: "How calls sounded, by phone provider (twilio, telnyx): the agents' wrap-up ratings (how many, the average out of 5, how many had each score, and each issue ticked: muffled, delay, echo, cut-out, noise, quiet) beside the medians of what their browsers measured (jitter, round trip, jitter buffer, playout delay, and the share of the callee's sound made up for missing audio). A server runs one provider at a time, so an A/B test reads as two providers over their own days. A team lead's and a manager's, as Reports." }),
  tool({ name: "get_access_log", title: "Access log", screen: "/admin/access-log", route: accessLog, method: "GET", path: "/api/admin/access-log", hints: READ,
    query: z.object({ before: z.string().regex(/^[1-9]\d{0,18}$/).optional().describe("The `next` cursor of the previous page."), limit: z.number().int().min(1).max(200).optional() }),
    description: "Every recording play, call-detail view and manager or lead change, newest first. Rows written through MCP carry the user agent `cape-mcp/<key id>`." }),
  tool({ name: "list_unresolved_executions", title: "Unresolved executions", screen: "/admin", route: unresolved, method: "GET", path: "/api/admin/unresolved", hints: READ,
    query: z.object({ disposition: z.enum(["all"]).optional().describe("`all` includes closed records."), limit: z.number().int().min(1).max(500).optional() }),
    description: "Phone-provider commands whose outcome Cape could not confirm, for a manager to reconcile." }),
  tool({ name: "get_sign_in_setup", title: "Sign-in setup", screen: "/admin", route: signIn, method: "GET", path: "/api/admin/sign-in", hints: READ,
    description: "How people get into this instance: password, Codefox sign-in, the allowed email domains." }),
];
