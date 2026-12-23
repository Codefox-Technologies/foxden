import { z } from "zod/v3";
import type { User } from "@/lib/auth/bootstrap";
import { canLead } from "@/lib/auth/roles";
import { json, PATH_ID } from "@/lib/admin/http";
import { reportingZone } from "./reporting-zone";
import { reportClients, type ReportQuery } from "./read";
import { outboundScope } from "./outbound-read";
import { RangeInvalid, RANGES, reportWindow, ZoneRefused } from "./zone";

/**
 * A person who is not a lead or a manager only ever gets their own figures: naming anyone else is 403
 * `own_figures_only`. That is the whole scoping rule, here, so the screen and the MCP tool cannot disagree. A line or
 * queue outside the viewer's clients is a 404.
 */
const params = z.object({
  range: z.enum(RANGES as [typeof RANGES[number], ...typeof RANGES[number][]]).default("today"),
  from: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  to: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  line: z.string().regex(PATH_ID).optional(),
  queue: z.string().regex(PATH_ID).optional(),
  campaign: z.string().regex(PATH_ID).optional(),
  agent: z.string().regex(PATH_ID).optional(),
  section: z.enum(["outbound"]).optional(),
  person: z.union([z.literal("me"), z.string().regex(PATH_ID)]).optional(),
}).strict();

export async function reportQuery(req: Request, user: User, scopeIds: (clients: string[]) => Promise<{ numbers: string[]; queues: string[] }>):
  Promise<(ReportQuery & { section?: "outbound"; personId?: string }) | Response> {
  const parsed = params.safeParse(Object.fromEntries(new URL(req.url).searchParams));
  if (!parsed.success) return json({ code: "invalid_request", issues: parsed.error.issues.map(i => ({ path: i.path.join("."), message: i.message })) }, 400);
  const p = parsed.data;
  // Every period is everyone's (the overhaul); what a non-lead may see is narrowed by person, never by period.
  const personId = p.person === "me" ? user.id : p.person ?? (canLead(user) ? undefined : user.id);
  if (!canLead(user) && (personId !== user.id || (p.agent !== undefined && p.agent !== user.id)))
    return json({ code: "forbidden", reason: "own_figures_only" }, 403);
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
  if (!await outboundScope(clients, p.campaign, personId ?? p.agent)) return json({ code: "not_found" }, 404);
  return { clients, window, numberId: p.line, queueId: p.queue, campaignId: p.campaign, userId: p.agent, section: p.section, personId };
}
