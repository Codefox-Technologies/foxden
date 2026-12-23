import type { Actor } from "@/lib/access/actor";
import { loadAccessScope } from "@/lib/access/boards";
import { resolveRecordRef } from "@/lib/api/lookups";
import { listSlaQueue } from "@/lib/core/sla/queue";
import { withReadSnapshot } from "@/lib/db/tx";
import { listTemplateVersions } from "./documents";
import { listApprovalPolicies, listCalendars, listRecurrenceRulesFor, listSlaPolicies, queueBoardId, recordSla } from "./read";

/**
 * Writes to this configuration are change sets, never a route. Secrets (endpoints, mailboxes, signing
 * keys) have no REST surface: credentials are forbidden to machines.
 */
const field = (raw: unknown, k: string): unknown => (raw && typeof raw === "object" ? (raw as Record<string, unknown>)[k] : undefined);
const archived = (raw: unknown) => field(raw, "include_archived") === "true" || field(raw, "include_archived") === true;

export async function slaQueueOp(actor: Actor, raw: unknown) {
  return withReadSnapshot(async (tx) => {
    const board = field(raw, "board");
    const boardId = await queueBoardId(tx, actor, typeof board === "string" ? board : undefined);
    // An empty queue, exactly as for a board that doesn't exist.
    if (boardId === null) return { items: [] };
    const limit = Number(field(raw, "limit") ?? 50);
    return { items: await listSlaQueue(tx, actor, { boardId, limit: Number.isFinite(limit) ? limit : 50 }) };
  });
}

export async function recordSlaOp(actor: Actor, raw: unknown) {
  return withReadSnapshot(async (tx) => {
    const ref = field(raw, "id");
    const id = await resolveRecordRef(tx, await loadAccessScope(tx, actor), typeof ref === "string" ? ref : "");
    return { clocks: await recordSla(tx, actor, id) };
  });
}

export const listCalendarsOp = (actor: Actor, raw: unknown) =>
  withReadSnapshot(async (tx) => ({ calendars: await listCalendars(tx, actor, { includeArchived: archived(raw) }) }));
export const listSlaPoliciesOp = (actor: Actor, raw: unknown) =>
  withReadSnapshot(async (tx) => ({ policies: await listSlaPolicies(tx, actor, { includeArchived: archived(raw) }) }));
export const listRecurrenceRulesOp = (actor: Actor, raw: unknown) =>
  withReadSnapshot(async (tx) => ({ rules: await listRecurrenceRulesFor(tx, actor, { includeArchived: archived(raw) }) }));
export const listApprovalPoliciesOp = (actor: Actor, raw: unknown) =>
  withReadSnapshot(async (tx) => ({ policies: await listApprovalPolicies(tx, actor, { includeArchived: archived(raw) }) }));
export const listTemplateVersionsOp = (actor: Actor, raw: unknown) =>
  withReadSnapshot(async (tx) => ({ versions: await listTemplateVersions(tx, actor, field(raw, "id")) }));
