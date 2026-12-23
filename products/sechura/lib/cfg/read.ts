import { sql } from "drizzle-orm";
import type { Actor } from "@/lib/access/actor";
import { loadAccessScope, type AccessScope } from "@/lib/access/boards";
import { capabilitiesOf, requireCapability } from "@/lib/access/capabilities";
import { visibleTypeIds } from "@/lib/api/lookups";
import { clocksOf } from "@/lib/core/sla/clock";
import { readableCard } from "@/lib/core/card/access";
import { loadTypeDefs } from "@/lib/core/defs";
import { notFound } from "@/lib/core/errors";
import { StoredDefinition, type SlaDefinition } from "@/lib/core/sla/policy";
import { readableRecordRefs } from "@/lib/core/time/readable";
import type { Id, ObjectTypeDef } from "@/lib/core/types";
import { one, rows, toDate, type Tx } from "@/lib/db/tx";
import { isUuid } from "@/lib/ids";

/**
 * Leak rules:
 * - configuration lists need `config.propose`, never a read-scope key or a guest;
 * - a policy or rule that names a board, or a source record, the reader can't read is absent;
 * - non-admins see only policies of types they have a readable board of;
 * - a record's SLA clocks need a readable record, else `not_found` byte-identical to a made-up id.
 * Nothing here holds a secret.
 */

const isAdmin = (a: Actor) => capabilitiesOf(a).has("config.approve");

const DAYS = ["sun", "mon", "tue", "wed", "thu", "fri", "sat"] as const;
const hhmm = (m: number) => `${String(Math.floor(m / 60)).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}`;

export interface CalendarView {
  id: Id; key: string; name: string; isDefault: boolean; archived: boolean; version: number; versionId: Id;
  /** In the change-set input form (CalendarInput), so an edit starts from it. */
  definition: { timezone: string; week: Record<string, Array<[string, string]>>; regions: string[]; customDays: Array<{ date: string; name: string }>; excludedDays: string[] };
}

export async function listCalendars(tx: Tx, actor: Actor, opts: { includeArchived?: boolean } = {}): Promise<CalendarView[]> {
  requireCapability(actor, "config.propose");
  const cs = await rows<{ id: Id; key: string; name: string; is_default: boolean; archived: boolean; current_version: number; vid: Id; timezone: string; week: Array<Array<{ start: number; end: number }>>; regions: string[]; excluded: string[] }>(tx, sql`
    SELECT c.id, c.key, c.name, c.is_default, c.archived_at IS NOT NULL AS archived, c.current_version, v.id AS vid, v.timezone, v.week,
           v.regions, v.excluded_days::text[] AS excluded
    FROM business_calendar c JOIN business_calendar_version v ON v.calendar_id = c.id AND v.version = c.current_version
    WHERE c.workspace_id = ${actor.principal.workspaceId} ${opts.includeArchived ? sql`` : sql`AND c.archived_at IS NULL`}
    ORDER BY c.is_default DESC, c.name, c.id`);
  const out: CalendarView[] = [];
  for (const c of cs) {
    const custom = await rows<{ date: string; name: string }>(tx, sql`
      SELECT day::text AS date, name FROM holiday WHERE calendar_version_id = ${c.vid} AND source = 'custom' ORDER BY day, name`);
    const week: Record<string, Array<[string, string]>> = {};
    c.week.forEach((intervals, i) => { if (intervals.length) week[DAYS[i]!] = intervals.map((x) => [hhmm(x.start), hhmm(x.end)]); });
    out.push({
      id: c.id, key: c.key, name: c.name, isDefault: c.is_default, archived: c.archived, version: c.current_version, versionId: c.vid,
      definition: { timezone: c.timezone, week, regions: c.regions ?? [], customDays: custom, excludedDays: Array.isArray(c.excluded) ? c.excluded : [] },
    });
  }
  return out;
}

export interface SlaPolicyView {
  id: Id; key: string; name: string; objectType: string; objectTypeName: string; rank: number; version: number; archived: boolean;
  /** In the change-set input form (keys, not ids), so an edit starts from it. */
  definition: Record<string, unknown>;
}

/** Unknown ids are left as ids. Also the workspace file's form (lib/config/export.ts). */
export function slaInputOf(def: SlaDefinition, defs: ObjectTypeDef, scope: AccessScope, calendarKey: string | null): Record<string, unknown> {
  const field = (id: Id) => defs.fields.find((f) => f.id === id);
  const status = field(def.statusFieldId);
  const stageKey = (id: Id) => (status ? (defs.stages.get(status.id) ?? []).find((s) => s.id === id)?.key : undefined) ?? id;
  const target = (t: { minutes: number; clock: string }) => (t.minutes % 60 === 0 ? { hours: t.minutes / 60, clock: t.clock } : { minutes: t.minutes, clock: t.clock });
  const mb = def.response?.metBy;
  return {
    statusField: status?.key,
    match: {
      ...(def.match.boardIds ? { boards: def.match.boardIds.map((id) => scope.boards.get(id)?.key ?? id) } : {}),
      ...(def.match.fields ? {
        fields: def.match.fields.map((m) => {
          const f = field(m.fieldId);
          return { field: f?.key ?? m.fieldId, anyOf: m.anyOf.map((v) => f?.options.choices?.find((c) => c.id === v)?.label ?? v) };
        }),
      } : {}),
    },
    start: def.start.on === "created" ? { on: "created" } : { on: "stage", stage: stageKey(def.start.stageId) },
    ...(def.response ? {
      response: {
        target: target(def.response.target),
        metBy: mb?.kind === "assigned" ? { kind: "assigned", field: field(mb.fieldId)?.key ?? mb.fieldId }
          : mb?.kind === "stage" ? { kind: "stage", stage: stageKey(mb.stageId) } : mb,
      },
    } : {}),
    ...(def.resolution ? { resolution: { target: target(def.resolution.target) } } : {}),
    reopen: def.reopen,
    warnAt: def.warnAt.map((x) => x / 1000),
    ...(calendarKey ? { calendar: calendarKey } : {}),
  };
}

export async function listSlaPolicies(tx: Tx, actor: Actor, opts: { includeArchived?: boolean } = {}): Promise<SlaPolicyView[]> {
  requireCapability(actor, "config.propose");
  const scope = await loadAccessScope(tx, actor);
  const types = isAdmin(actor) ? null : visibleTypeIds(scope);
  const ps = await rows<{ id: Id; key: string; name: string; object_type_id: Id; rank: number; current_version: number; archived: boolean; definition: unknown; calendar_key: string | null }>(tx, sql`
    SELECT p.id, p.key, p.name, p.object_type_id, p.rank, p.current_version, p.archived_at IS NOT NULL AS archived, v.definition, c.key AS calendar_key
    FROM sla_policy p JOIN sla_policy_version v ON v.policy_id = p.id AND v.version = p.current_version
    LEFT JOIN business_calendar c ON c.id = v.calendar_id
    WHERE p.workspace_id = ${actor.principal.workspaceId} ${opts.includeArchived ? sql`` : sql`AND p.archived_at IS NULL`}
    ORDER BY p.rank, p.name, p.id`);
  const out: SlaPolicyView[] = [];
  for (const p of ps) {
    if (types && !types.has(p.object_type_id)) continue;
    const def = StoredDefinition.parse(p.definition);
    if ((def.match.boardIds ?? []).some((b) => !scope.grants.has(b))) continue;
    const defs = await loadTypeDefs(tx, p.object_type_id);
    out.push({
      id: p.id, key: p.key, name: p.name, objectType: defs.key, objectTypeName: defs.name, rank: p.rank, version: p.current_version, archived: p.archived,
      definition: slaInputOf(def, defs, scope, p.calendar_key),
    });
  }
  return out;
}

export interface RecurrenceRuleView {
  id: Id; key: string | null; name: string; board: string; rrule: string; dtstart: Date; timezone: string;
  lead: { amount: number; unit: string }; calendar: string | null; active: boolean;
  nextOccurrence: Date | null; nextFireAt: Date | null; occurrences: number;
  source: { id: Id; displayId: string; title: string } | null;
  create: { board: string; title: string; dueField?: string; linkField?: string } | null;
}

export async function listRecurrenceRulesFor(tx: Tx, actor: Actor, opts: { includeArchived?: boolean } = {}): Promise<RecurrenceRuleView[]> {
  requireCapability(actor, "config.propose");
  const scope = await loadAccessScope(tx, actor);
  const rs = await rows<{ id: Id; key: string | null; name: string; board_id: Id; rrule: string; dtstart: unknown; timezone: string; lead_amount: number; lead_unit: string; calendar_key: string | null; active: boolean; next_occurrence: unknown; next_fire_at: unknown; occurrence_count: number; source_record_id: Id | null; create_spec: { board: string; title: string; dueField?: string; linkField?: string } | null }>(tx, sql`
    SELECT r.*, c.key AS calendar_key FROM recurrence_rule r LEFT JOIN business_calendar c ON c.id = r.calendar_id
    WHERE r.workspace_id = ${actor.principal.workspaceId} ${opts.includeArchived ? sql`` : sql`AND r.active`}
    ORDER BY r.next_occurrence NULLS LAST, r.name, r.id`);
  const sources = await readableRecordRefs(tx, scope, rs.flatMap((x) => (x.source_record_id ? [x.source_record_id] : [])));
  const out: RecurrenceRuleView[] = [];
  for (const x of rs) {
    const createBoard = x.create_spec?.board;
    if (!scope.grants.has(x.board_id) || (createBoard && !scope.grants.has(createBoard))) continue;
    const src = x.source_record_id ? sources.get(x.source_record_id) : null;
    if (x.source_record_id && !src) continue;
    out.push({
      id: x.id, key: x.key, name: x.name, board: scope.boards.get(x.board_id)!.key, rrule: x.rrule, dtstart: toDate(x.dtstart)!, timezone: x.timezone,
      lead: { amount: x.lead_amount, unit: x.lead_unit }, calendar: x.calendar_key, active: x.active,
      nextOccurrence: toDate(x.next_occurrence), nextFireAt: toDate(x.next_fire_at), occurrences: x.occurrence_count,
      source: src ? { id: x.source_record_id!, displayId: src.displayId, title: src.title } : null,
      create: x.create_spec ? { ...x.create_spec, board: scope.boards.get(x.create_spec.board)?.key ?? x.create_spec.board } : null,
    });
  }
  return out;
}

export interface ApprovalPolicyView { id: Id; key: string; name: string; objectType: string; objectTypeName: string; version: number; archived: boolean; definition: unknown }

export async function listApprovalPolicies(tx: Tx, actor: Actor, opts: { includeArchived?: boolean } = {}): Promise<ApprovalPolicyView[]> {
  requireCapability(actor, "config.propose");
  const types = isAdmin(actor) ? null : visibleTypeIds(await loadAccessScope(tx, actor));
  const ps = await rows<{ id: Id; key: string; name: string; object_type_id: Id; type_key: string; type_name: string; current_version: number; archived: boolean; definition: unknown }>(tx, sql`
    SELECT p.id, p.key, p.name, p.object_type_id, t.key AS type_key, t.name AS type_name, p.current_version, p.archived_at IS NOT NULL AS archived, v.definition
    FROM approval_policy p JOIN object_type t ON t.id = p.object_type_id
    JOIN approval_policy_version v ON v.policy_id = p.id AND v.version = p.current_version
    WHERE p.workspace_id = ${actor.principal.workspaceId} ${opts.includeArchived ? sql`` : sql`AND p.archived_at IS NULL`}
    ORDER BY p.name, p.id`);
  return ps.filter((p) => !types || types.has(p.object_type_id)).map((p) => ({
    id: p.id, key: p.key, name: p.name, objectType: p.type_key, objectTypeName: p.type_name, version: p.current_version, archived: p.archived, definition: p.definition,
  }));
}

export interface RecordSlaView {
  clockId: Id; policy: string; state: string; paused: boolean; pauseReason: string | null; startedAt: Date;
  targets: Array<{
    target: "response" | "resolution"; state: "pending" | "met"; dueAt: Date | null; metAt: Date | null; breached: boolean;
    /** A warning threshold (`warnAt`) has passed for this target. */
    warned: boolean;
  }>;
}

export async function recordSla(tx: Tx, actor: Actor, recordId: unknown): Promise<RecordSlaView[]> {
  if (!isUuid(recordId)) throw notFound();
  await readableCard(tx, actor, recordId); // not_found for an unreadable or missing record
  const clocks = await clocksOf(tx, recordId);
  const names = new Map((await rows<{ id: Id; name: string }>(tx, sql`
    SELECT id, name FROM sla_policy WHERE id = ANY(ARRAY[${sql.join([...new Set(clocks.map((c) => c.policyId)), "00000000-0000-0000-0000-000000000000"].map((i) => sql`${i}`), sql`, `)}]::uuid[])`)).map((p) => [p.id, p.name]));
  const warned = new Set((await rows<{ k: string }>(tx, sql`
    SELECT clock_id || ':' || target || ':' || generation AS k FROM sla_notice
    WHERE clock_id = ANY(ARRAY[${sql.join([...clocks.map((c) => c.id), "00000000-0000-0000-0000-000000000000"].map((i) => sql`${i}`), sql`, `)}]::uuid[]) AND threshold < 1000`)).map((r) => r.k));
  return clocks.map((c) => ({
    clockId: c.id, policy: names.get(c.policyId) ?? "SLA", state: c.state, paused: c.waitingStage || c.manualPause, pauseReason: c.pauseReason,
    startedAt: c.startedAt,
    targets: (["response", "resolution"] as const).flatMap((t) => {
      const ts = c[t];
      if (!ts) return [];
      return [{ target: t, state: ts.state, dueAt: ts.dueAt, metAt: ts.metAt, breached: c.breaches.some((b) => b.target === t && b.generation === ts.generation), warned: warned.has(`${c.id}:${t}:${ts.generation}`) }];
    }),
  }));
}

/** By key. Unreadable = absent: the queue is empty for it, as for a missing board. */
export async function queueBoardId(tx: Tx, actor: Actor, key: string | null | undefined): Promise<Id | undefined | null> {
  if (!key) return undefined;
  const scope = await loadAccessScope(tx, actor);
  for (const b of scope.boards.values()) if (b.key === key && scope.grants.has(b.id)) return b.id;
  return null;
}

export async function calendarHolidaysFor(tx: Tx, actor: Actor, calendarKey: string, from: string, to: string) {
  requireCapability(actor, "config.propose");
  const c = await one<{ vid: Id }>(tx, sql`
    SELECT v.id AS vid FROM business_calendar c JOIN business_calendar_version v ON v.calendar_id = c.id AND v.version = c.current_version
    WHERE c.workspace_id = ${actor.principal.workspaceId} AND c.key = ${calendarKey}`);
  if (!c) throw notFound("calendar");
  return rows<{ date: string; name: string; source: string }>(tx, sql`
    SELECT h.day::text AS date, h.name, h.source FROM holiday h JOIN business_calendar_version v ON v.id = h.calendar_version_id
    WHERE h.calendar_version_id = ${c.vid} AND h.day BETWEEN ${from}::date AND ${to}::date AND NOT (h.day = ANY(v.excluded_days))
    ORDER BY h.day, h.name`);
}
