import { z } from "zod/v3";
import type { User } from "@/lib/auth/bootstrap";
import { json, PATH_ID } from "@/lib/admin/http";
import { reportingZone } from "./reporting-zone";
import { reportClients, type ReportQuery } from "./read";
import { outboundScope } from "./outbound-read";
import { RangeInvalid, reportWindow, ZoneRefused } from "./zone";

/**
 * The query both report routes take: `range=today|week|custom` (default
 * today), `from`/`to` (YYYY-MM-DD, custom only, at most 400 days), `line`
 * (`numbers.id`) and `queue` (`queues.id`), both optional; stage 10 P2: `campaign` (`campaigns.id`) and `agent`
 * (`users.id`) narrow the outbound section only, and `section=outbound` picks the outbound CSV. Resolved to a window
 * in the centre's reporting zone and the viewer's clients, or the response to
 * return: 400 for a bad query, 404 for a line or queue outside the viewer's
 * clients, 409 when the zone cannot be a reporting zone on a day in range (BK-1).
 */
const params = z.object({
  range: z.enum(["today", "week", "custom"]).default("today"),
  from: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  to: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  line: z.string().regex(PATH_ID).optional(),
  queue: z.string().regex(PATH_ID).optional(),
  campaign: z.string().regex(PATH_ID).optional(),
  agent: z.string().regex(PATH_ID).optional(),
  section: z.enum(["outbound"]).optional(),
}).strict();

export async function reportQuery(req: Request, user: User, scopeIds: (clients: string[]) => Promise<{ numbers: string[]; queues: string[] }>):
  Promise<(ReportQuery & { section?: "outbound" }) | Response> {
  const parsed = params.safeParse(Object.fromEntries(new URL(req.url).searchParams));
  if (!parsed.success) return json({ code: "invalid_request", issues: parsed.error.issues.map(i => ({ path: i.path.join("."), message: i.message })) }, 400);
  const p = parsed.data;
  // Plan 02 P4: a lead sees today; the week, a custom range and the export are the admin's.
  if (p.range !== "today" && user.role !== "admin") return json({ code: "forbidden", reason: "admin_only_range" }, 403);
  const zone = await reportingZone();
  let window;
  try { window = reportWindow(p, Date.now(), zone); }
  catch (error) {
    if (error instanceof RangeInvalid) return json({ code: "invalid_request", issues: [{ path: "range", message: error.message }] }, 400);
    if (error instanceof ZoneRefused) return json({ code: "zone_refused", zone: error.zone, date: error.date, message: error.message }, 409);
    throw error;
  }
  const clients = await reportClients(user);
  if (p.line !== undefined || p.queue !== undefined) {
    const known = await scopeIds(clients);
    if ((p.line !== undefined && !known.numbers.includes(p.line)) || (p.queue !== undefined && !known.queues.includes(p.queue)))
      return json({ code: "not_found" }, 404);
  }
  if (!await outboundScope(clients, p.campaign, p.agent)) return json({ code: "not_found" }, 404);
  return { clients, window, numberId: p.line, queueId: p.queue, campaignId: p.campaign, userId: p.agent, section: p.section };
}
