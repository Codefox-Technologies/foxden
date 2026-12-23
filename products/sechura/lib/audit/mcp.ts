import { z } from "zod/v4";
import type { Actor } from "@/lib/access/actor";
import { ApiError } from "@/lib/api/errors";
import { apiRead } from "@/lib/api/operations";
import { issuesText } from "@/lib/api/schemas";
import { tool, type WorkToolset } from "@/lib/mcp/define";
import { actionLabel, ownActionLabel } from "./labels";
import { listOwnSecurityEvents } from "./own";
import { AUDIT_CHANNELS, AUDIT_SOURCES, listAuditEvents, requireAuditReader } from "./read";

/**
 * The same rule as /settings/audit: an admin's own credential only, and an event on a board that admin
 * can't read says only that it happened.
 */
export const AuditInput = z.object({
  source: z.enum(AUDIT_SOURCES).optional().describe("Only events from this source."),
  actor: z.string().uuid().optional().describe("Only events by this person, agent or automation (a principal id from an earlier result)."),
  channel: z.enum(AUDIT_CHANNELS).optional().describe("Only events through this channel."),
  since: z.string().datetime({ offset: true }).optional().describe("Only events at or after this time (ISO 8601)."),
  until: z.string().datetime({ offset: true }).optional().describe("Only events before this time (ISO 8601)."),
  limit: z.number().int().min(1).max(100).optional().describe("Events per page (default 50)."),
  cursor: z.string().max(500).optional().describe("next_cursor from the previous page."),
}).strict();

export async function listAuditEventsOp(actor: Actor, raw: unknown) {
  requireAuditReader(actor);
  const r = AuditInput.safeParse(raw ?? {});
  if (!r.success) throw new ApiError(422, "validation", issuesText(r.error));
  const p = r.data;
  return apiRead(async (tx) => {
    const page = await listAuditEvents(tx, actor, {
      ...(p.source ? { source: p.source } : {}), ...(p.channel ? { channel: p.channel } : {}), ...(p.actor ? { actorId: p.actor } : {}),
      ...(p.since ? { since: new Date(p.since) } : {}), ...(p.until ? { until: new Date(p.until) } : {}),
    }, { cursor: p.cursor ?? null, limit: p.limit });
    return {
      events: page.events.map((e) => ({
        id: e.id, at: e.at.toISOString(), source: e.source, action: e.action, summary: actionLabel(e),
        actor: e.actor, channel: e.channel, target: e.target, private: e.private, detail: e.detail, ip: e.ip,
      })),
      next_cursor: page.nextCursor,
    };
  });
}

export const OwnInput = z.object({
  limit: z.number().int().min(1).max(100).optional().describe("Events per page (default 50)."),
  cursor: z.string().max(500).optional().describe("next_cursor from the previous page."),
}).strict();

/** The credential holder's own security activity; never anyone else's. */
export async function listMySecurityEventsOp(actor: Actor, raw: unknown) {
  const r = OwnInput.safeParse(raw ?? {});
  if (!r.success) throw new ApiError(422, "validation", issuesText(r.error));
  return apiRead(async (tx) => {
    const page = await listOwnSecurityEvents(tx, actor, { cursor: r.data.cursor ?? null, limit: r.data.limit });
    return {
      events: page.events.map((e) => ({ ...e, at: e.at.toISOString(), summary: ownActionLabel(e.action) })),
      next_cursor: page.nextCursor,
    };
  });
}

export const AUDIT_TOOLS: WorkToolset = [
  tool({
    name: "list_audit_events", title: "List audit events", scope: "read",
    description: "The workspace's audit log, newest first: sign-ins and access changes, record history (who and what kind, never values), " +
      "configuration changes, approvals, what automations sent, secret access, public links, the SCIM directory's changes, AI calls " +
      "(and those refused before anything was sent) and changes to teams. Managers only. " +
      "An event on a board this credential's holder can't read is marked private and names no board, record or value. Pages with cursor.",
  }, AuditInput, listAuditEventsOp),
  tool({
    name: "list_my_security_events", title: "List my security activity", scope: "read",
    description: "Security activity on this credential holder's own account, newest first: sign-ins and refused sign-ins, " +
      "re-authentication, sign-outs and ended sessions, API keys and the break-glass password. Only ever your own. Pages with cursor.",
  }, OwnInput, listMySecurityEventsOp),
];
