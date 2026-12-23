import { sql } from "drizzle-orm";
import type { Actor } from "@/lib/access/actor";
import { DomainError } from "@/lib/core/errors";
import type { Id } from "@/lib/core/types";
import { rows, toDate, withCommandTx, type Tx } from "@/lib/db/tx";
import { newId } from "@/lib/ids";
import { defineRecurring, DAY_MS } from "@/lib/jobs/recurring";

/**
 * Append-only, and this file is the only writer. The detail names attributes, never values: a SCIM request
 * carries names, addresses and (Okta) a password.
 * `kept`: SCIM asked to undo what a hand did, and the hand's state stayed. `refused`: an error answered,
 * with its reason.
 */
export type ScimOutcome = "ok" | "kept" | "refused";

export interface ScimEventInput {
  workspaceId: Id;
  channel: "scim" | "ui";
  tokenId?: Id | null;
  actorId?: Id | null;
  action: string;
  outcome: ScimOutcome;
  reason?: string | null;
  targetType?: "user" | "group" | "token" | null;
  targetId?: Id | null;
  detail?: Record<string, unknown>;
  ip?: string | null;
}

export async function recordScimEvent(tx: Tx, e: ScimEventInput): Promise<void> {
  await tx.execute(sql`
    INSERT INTO scim_event (id, workspace_id, channel, token_id, actor_id, action, outcome, reason, target_type, target_id, detail, ip)
    VALUES (${newId()}, ${e.workspaceId}, ${e.channel}, ${e.tokenId ?? null}, ${e.actorId ?? null}, ${e.action}, ${e.outcome},
            ${e.reason ?? null}, ${e.targetType ?? null}, ${e.targetId ?? null}, ${JSON.stringify(e.detail ?? {})}::jsonb, ${e.ip ?? null})`);
}

export interface ScimEventView {
  id: Id; at: Date; channel: "scim" | "ui"; action: string; outcome: ScimOutcome; reason: string | null;
  /** The token's label (scim) or the admin's name (ui). */
  by: string;
  targetType: "user" | "group" | "token" | null; targetId: Id | null;
  /** The person, team or token named now; null when there is none. */
  target: string | null;
  /** So a kept reactivation still needs an admin. */
  targetDeactivated: boolean;
  detail: Record<string, unknown>;
}

/** Admins, from the app. Successful reads only on request. */
export async function listScimEvents(tx: Tx, actor: Actor, opts: { limit?: number; outcomes?: ScimOutcome[]; includeReads?: boolean } = {}): Promise<ScimEventView[]> {
  if (actor.channel !== "ui" || actor.principal.role !== "admin" || actor.principal.deactivatedAt)
    throw new DomainError("forbidden", "Only a manager can see SCIM's activity, from the app.");
  const limit = Math.min(Math.max(1, opts.limit ?? 50), 200);
  const outcomes = opts.outcomes?.length ? opts.outcomes : ["ok", "kept", "refused"];
  const r = await rows<Record<string, unknown>>(tx, sql`
    SELECT e.id, e.at, e.channel, e.action, e.outcome, e.reason, e.target_type, e.target_id, e.detail,
      COALESCE(t.label, a.name, '') AS by,
      CASE e.target_type WHEN 'user' THEN p.name WHEN 'group' THEN te.name WHEN 'token' THEN tt.label END AS target,
      (e.target_type = 'user' AND p.deactivated_at IS NOT NULL) AS target_deactivated
    FROM scim_event e
    LEFT JOIN scim_token t ON t.id = e.token_id
    LEFT JOIN principal a ON a.id = e.actor_id
    LEFT JOIN principal p ON e.target_type = 'user' AND p.id = e.target_id AND p.kind = 'member'
    LEFT JOIN team te ON e.target_type = 'group' AND te.id = e.target_id
    LEFT JOIN scim_token tt ON e.target_type = 'token' AND tt.id = e.target_id
    WHERE e.workspace_id = ${actor.principal.workspaceId}
      AND e.outcome = ANY(ARRAY[${sql.join(outcomes.map((o) => sql`${o}`), sql`, `)}]::text[])
      ${opts.includeReads ? sql`` : sql`AND NOT (e.outcome = 'ok' AND e.action IN ('users.list', 'users.get', 'groups.list', 'groups.get'))`}
    ORDER BY e.at DESC, e.id DESC
    LIMIT ${limit}`);
  return r.map((x) => ({
    id: x.id as Id, at: toDate(x.at)!, channel: x.channel as "scim" | "ui", action: x.action as string,
    outcome: x.outcome as ScimOutcome, reason: (x.reason as string | null) ?? null, by: x.by as string,
    targetType: (x.target_type as ScimEventView["targetType"]) ?? null, targetId: (x.target_id as Id | null) ?? null,
    target: (x.target as string | null) ?? null, targetDeactivated: x.target_deactivated === true,
    detail: (x.detail as Record<string, unknown>) ?? {},
  }));
}

/** As security_event. The trigger (0054) lets only this delete, and only older rows. */
export const SCIM_EVENT_RETENTION_DAYS = 400;
/** As security_event's. */
export const SCIM_EVENT_ADDRESS_DAYS = 90;
const BATCH = 5_000;

/** The events stay (0061 lets only this through). */
export async function blankScimEventAddresses(): Promise<number> {
  let total = 0;
  for (;;) {
    const n = await withCommandTx(async (tx) => {
      await tx.execute(sql`SET LOCAL sechura.scim_event_purge = 'on'`);
      return (await rows(tx, sql`
        UPDATE scim_event SET ip = NULL WHERE id IN (
          SELECT id FROM scim_event WHERE at < now() - make_interval(days => ${SCIM_EVENT_ADDRESS_DAYS}::int) AND ip IS NOT NULL LIMIT ${BATCH})
        RETURNING id`)).length;
    });
    total += n;
    if (n < BATCH) return total;
  }
}

export async function purgeScimEvents(): Promise<number> {
  let total = 0;
  for (;;) {
    const n = await withCommandTx(async (tx) => {
      await tx.execute(sql`SET LOCAL sechura.scim_event_purge = 'on'`);
      const gone = await rows(tx, sql`
        DELETE FROM scim_event WHERE id IN (
          SELECT id FROM scim_event WHERE at < now() - make_interval(days => ${SCIM_EVENT_RETENTION_DAYS}::int) LIMIT ${BATCH})
        RETURNING id`);
      return gone.length;
    });
    total += n;
    if (n < BATCH) return total;
  }
}

defineRecurring({ kind: "scim.purge", everyMs: DAY_MS, run: async () => { await blankScimEventAddresses(); await purgeScimEvents(); } });
