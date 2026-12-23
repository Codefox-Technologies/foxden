import { sql } from "drizzle-orm";
import { isSystem, type Actor } from "@/lib/access/actor";
import { capabilitiesOf, requireCapability } from "@/lib/access/capabilities";
import { DomainError, notFound } from "@/lib/core/errors";
import type { Id } from "@/lib/core/types";
import { newId, isUuid } from "@/lib/ids";
import { one, rows, type Tx } from "@/lib/db/tx";
import { type AbsenceSpan, type Calendar, type WeekHours } from "./math";
import { diffDays, isDay, type Day } from "./time";
import { capacityFromHours } from "@/lib/core/workspace/clock";
import { readWorkingWeek } from "@/lib/core/workspace/settings";

/**
 * Capacity is set by someone who manages members; an absence by the person themselves too. Someone outside
 * the workspace, or an absence you may not see, is `not_found`, never `forbidden`. No reason is stored for
 * an absence: colleagues see that someone is away, never why.
 */
const invalid = (m: string) => new DomainError("validation", m);
const MAX_ABSENCE_DAYS = 367;

const canManage = (actor: Actor) => isSystem(actor) || capabilitiesOf(actor).has("members.manage");
/** Staff see everyone's absences; a guest sees only their own. */
const seesOthersAbsences = (actor: Actor) => isSystem(actor) || actor.principal.kind === "member" || actor.principal.kind === "agent";

async function workspacePerson(tx: Tx, actor: Actor, principalId: unknown): Promise<Id> {
  if (!isUuid(principalId)) throw notFound("person");
  const p = await one<{ id: Id; kind: string }>(tx, sql`
    SELECT id, kind FROM principal
    WHERE id = ${principalId} AND workspace_id = ${actor.principal.workspaceId} AND kind IN ('member', 'guest', 'agent')
    FOR NO KEY UPDATE`);
  if (!p) throw notFound("person");
  if (p.kind === "agent") throw invalid("An agent has no working hours or absences: only people are scheduled.");
  return p.id;
}

export function parseWeek(input: unknown): WeekHours {
  if (!Array.isArray(input) || input.length !== 7) throw invalid("Capacity needs hours for each of the seven weekdays, Monday first.");
  for (const h of input) {
    if (typeof h !== "number" || !Number.isFinite(h) || h < 0 || h > 24) throw invalid("Each day's capacity must be between 0 and 24 hours.");
    if (Math.round(h * 100) / 100 !== h) throw invalid("Capacity is kept to the hundredth of an hour.");
  }
  return input as unknown as WeekHours;
}

export async function setCapacity(tx: Tx, actor: Actor, input: { principalId: Id; hours: unknown }): Promise<{ principalId: Id; hours: WeekHours }> {
  if (!isSystem(actor)) requireCapability(actor, "records.write");
  if (!canManage(actor)) requireCapability(actor, "members.manage");
  const hours = parseWeek(input.hours);
  const who = await workspacePerson(tx, actor, input.principalId);
  await tx.execute(sql`
    INSERT INTO capacity (principal_id, workspace_id, hours, updated_by)
    VALUES (${who}, ${actor.principal.workspaceId}, ARRAY[${sql.join(hours.map((h) => sql`${String(h)}`), sql`, `)}]::numeric[], ${isSystem(actor) ? null : actor.principal.id})
    ON CONFLICT (principal_id) DO UPDATE SET hours = EXCLUDED.hours, updated_by = EXCLUDED.updated_by, updated_at = now()`);
  return { principalId: who, hours };
}

export async function recordAbsence(tx: Tx, actor: Actor, input: { principalId: Id; start: unknown; end: unknown }): Promise<AbsenceSpan & { id: Id }> {
  if (!isSystem(actor)) requireCapability(actor, "records.write");
  const self = input.principalId === actor.principal.id;
  // Someone you can't manage is answered like someone who doesn't exist.
  if (!self && !canManage(actor)) throw notFound("person");
  const who = await workspacePerson(tx, actor, input.principalId);
  if (!isDay(input.start) || !isDay(input.end)) throw invalid("An absence needs a first and last day (YYYY-MM-DD).");
  if (input.end < input.start) throw invalid("An absence can't end before it starts.");
  if (diffDays(input.start, input.end) >= MAX_ABSENCE_DAYS) throw invalid("Record an absence a year at a time at most.");
  const id = newId();
  await tx.execute(sql`
    INSERT INTO absence (id, workspace_id, principal_id, starts_on, ends_on, created_by)
    VALUES (${id}, ${actor.principal.workspaceId}, ${who}, ${input.start}::date, ${input.end}::date, ${isSystem(actor) ? null : actor.principal.id})`);
  return { id, principalId: who, start: input.start, end: input.end };
}

export async function removeAbsence(tx: Tx, actor: Actor, input: { absenceId: Id }): Promise<void> {
  if (!isSystem(actor)) requireCapability(actor, "records.write");
  if (!isUuid(input.absenceId)) throw notFound("absence");
  const a = await one<{ principal_id: Id }>(tx, sql`
    SELECT principal_id FROM absence WHERE id = ${input.absenceId} AND workspace_id = ${actor.principal.workspaceId} FOR UPDATE`);
  if (!a || (a.principal_id !== actor.principal.id && !canManage(actor))) throw notFound("absence");
  await tx.execute(sql`DELETE FROM absence WHERE id = ${input.absenceId}`);
}

/**
 * A guest sees only their own absences: others' come back empty, so their days read as working. Someone
 * with no capacity of their own works the default business calendar's hours, else 8 hours, Monday to
 * Friday.
 */
export async function loadCalendar(tx: Tx, actor: Actor, principalIds: readonly Id[], from: Day, to: Day): Promise<Calendar> {
  const ids = [...new Set(principalIds.filter(isUuid))];
  const hours = await readWorkingWeek(tx, actor.principal.workspaceId);
  const fallback = hours ? { defaultWeek: capacityFromHours(hours) as unknown as WeekHours } : {};
  if (!ids.length) return { capacity: new Map(), absences: [], ...fallback };
  const list = sql`ARRAY[${sql.join(ids.map((id) => sql`${id}`), sql`, `)}]::uuid[]`;
  const caps = await rows<{ principal_id: Id; hours: string[] }>(tx, sql`
    SELECT principal_id, hours::text[] AS hours FROM capacity
    WHERE workspace_id = ${actor.principal.workspaceId} AND principal_id = ANY(${list})`);
  const visible = seesOthersAbsences(actor) ? list : sql`ARRAY[${actor.principal.id}]::uuid[]`;
  const abs = await rows<{ id: Id; principal_id: Id; s: string; e: string }>(tx, sql`
    SELECT id, principal_id, starts_on::text AS s, ends_on::text AS e FROM absence
    WHERE workspace_id = ${actor.principal.workspaceId} AND principal_id = ANY(${list}) AND principal_id = ANY(${visible})
      AND starts_on <= ${to}::date AND ends_on >= ${from}::date
    ORDER BY principal_id, starts_on`);
  return {
    capacity: new Map(caps.map((c) => [c.principal_id, c.hours.map(Number) as unknown as WeekHours])),
    absences: abs.map((a) => ({ id: a.id, principalId: a.principal_id, start: a.s, end: a.e })),
    ...fallback,
  };
}
