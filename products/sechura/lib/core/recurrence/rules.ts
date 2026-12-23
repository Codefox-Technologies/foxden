import { sql } from "drizzle-orm";
import { z } from "zod/v3";
import { addZonedDays, localDateString, shiftBusinessDays, wallClock } from "@codefox/shared/calendar/business-time.ts";
import { loadActor, loadSystemPrincipal, type Actor } from "@/lib/access/actor";
import { loadAccessScope, readableBoardByKey } from "@/lib/access/boards";
import { requireCapability } from "@/lib/access/capabilities";
import { emitTrigger } from "@/lib/automations/contract";
import { one, rows, toDate, withCommandTx, type Tx } from "@/lib/db/tx";
import { isUuid, newId } from "@/lib/ids";
import { queuePush } from "@/lib/push/queue";
import { notifiable } from "../card/access";
import { wantsNotice } from "../preferences/keys";
import { notificationPrefsOf } from "../preferences/store";
import { loadRecords } from "../records/rows";
import { currentCalendarVersionId, loadCalendarVersion } from "../calendar/calendar";
import { isDomainError, DomainError, notFound } from "../errors";
import { createRecord } from "../records/commands";
import { ident } from "../ddl/manager";
import { loadTypeDefs, typeOfRecord } from "../defs";
import { readableRecordRefs } from "../time/readable";
import type { Id } from "../types";
import { formatRRule, nextOccurrence, parseRRule, RRuleError } from "./rrule";

/**
 * Each occurrence FIRES `lead` before it is due: one `recurrence_occurrence` row (the dedup), a
 * `recurrence.due` trigger and, with a create spec, a record made with the rule owner's permissions as
 * they are at that moment. Occurrences already past when a rule is created are skipped; those missed while
 * the worker was down fire on the next tick, oldest first.
 */

const invalid = (message: string, details?: Record<string, unknown>) => new DomainError("validation", message, details);

export const CreateSpec = z.object({
  /** Board key or id the generated record goes on. */
  board: z.string().min(1),
  /** `{date}` = the occurrence's local date, `{source}` = the source record's title. */
  title: z.string().trim().min(1).max(500),
  values: z.record(z.string(), z.unknown()).default({}),
  /** A date or datetime field set to the occurrence. */
  dueField: z.string().optional(),
  /** A link field on the generated type, set to the source record. */
  linkField: z.string().optional(),
}).strict();

export const RuleInput = z.object({
  board: z.string().min(1),
  sourceRecordId: z.string().uuid().optional(),
  name: z.string().trim().min(1).max(120),
  rrule: z.string().min(1).max(500),
  /** Local wall clock of the first occurrence, `YYYY-MM-DDTHH:MM`, in `timezone`. */
  dtstart: z.string().regex(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/),
  /** Defaults to the workspace timezone. */
  timezone: z.string().min(1).max(64).optional(),
  lead: z.object({ amount: z.number().int().min(0).max(3660), unit: z.enum(["days", "business_days"]) }).strict().default({ amount: 0, unit: "days" }),
  /** For business-day leads; defaults to the workspace default calendar. */
  calendar: z.string().optional(),
  create: CreateSpec.optional(),
}).strict();
export type RuleInputT = z.input<typeof RuleInput>;

interface RuleRow {
  id: Id; workspace_id: Id; board_id: Id; source_record_id: Id | null; name: string; rrule: string;
  dtstart: unknown; timezone: string; lead_amount: number; lead_unit: "days" | "business_days"; calendar_id: Id | null;
  create_spec: z.infer<typeof CreateSpec> | null; run_as: Id; next_occurrence: unknown; next_fire_at: unknown;
  occurrence_count: number; active: boolean; version: number;
  calendar_version_id: Id | null; calendar_pinned: boolean;
}

type FireShape = Pick<RuleRow, "workspace_id" | "lead_amount" | "lead_unit" | "calendar_id" | "timezone"> &
  Partial<Pick<RuleRow, "board_id" | "create_spec" | "calendar_version_id" | "calendar_pinned">>;

/**
 * A rule on a private board uses the calendar version current when its owner approved it; an admin's edit
 * reaches it only when the owner re-approves. Other rules follow the current version.
 */
async function calendarVersionFor(tx: Tx, r: FireShape): Promise<Id | null> {
  if (r.calendar_pinned && r.board_id) {
    const boards = [r.board_id, ...(r.create_spec?.board && isUuid(r.create_spec.board) ? [r.create_spec.board] : [])];
    const priv = await one(tx, sql`SELECT 1 FROM board WHERE visibility = 'private' AND id = ANY(ARRAY[${sql.join(boards.map((b) => sql`${b}`), sql`, `)}]::uuid[])`);
    if (priv) return r.calendar_version_id ?? null;
  }
  return currentCalendarVersionId(tx, r.workspace_id, r.calendar_id);
}

async function fireAtFor(tx: Tx, r: FireShape, occurrence: Date): Promise<Date> {
  if (r.lead_amount === 0) return occurrence;
  if (r.lead_unit === "days") return addZonedDays(occurrence, -r.lead_amount, r.timezone);
  const cal = await loadCalendarVersion(tx, await calendarVersionFor(tx, r));
  return shiftBusinessDays(cal, occurrence, -r.lead_amount);
}

export interface RuleRef { id: Id; nextOccurrence: Date | null; nextFireAt: Date | null; rrule: string }

/** Needs `config.approve`; the source record must be readable. */
export async function createRecurrenceRule(tx: Tx, actor: Actor, input: RuleInputT, now: Date = new Date()): Promise<RuleRef> {
  requireCapability(actor, "config.approve");
  return insertRecurrenceRule(tx, actor, input, now);
}

/**
 * `actor` must read the rule's boards and source, and the rule runs with their authority. Who approves was
 * decided by the proposal layer.
 */
export async function insertRecurrenceRule(tx: Tx, actor: Actor, input: RuleInputT, now: Date = new Date(), opts: { key?: string } = {}): Promise<RuleRef> {
  const r = RuleInput.safeParse(input);
  if (!r.success) throw invalid("That recurrence isn't valid.", { issues: r.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`) });
  const v = r.data;
  const ws = actor.principal.workspaceId;
  const scope = await loadAccessScope(tx, actor);
  const board = readableBoardByKey(scope, v.board) ?? (scope.grants.has(v.board) ? scope.boards.get(v.board) : undefined);
  if (!board) throw notFound("board");
  if (v.sourceRecordId && !(await readableRecordRefs(tx, scope, [v.sourceRecordId])).has(v.sourceRecordId)) throw notFound();
  if (v.create) {
    const target = readableBoardByKey(scope, v.create.board) ?? (scope.grants.has(v.create.board) ? scope.boards.get(v.create.board) : undefined);
    if (!target) throw notFound("board");
    v.create.board = target.id;
  }
  let rule;
  try { rule = parseRRule(v.rrule); } catch (e) {
    if (e instanceof RRuleError) throw invalid(`That repeat rule isn't supported: ${e.message}.`, { field: "rrule" });
    throw e;
  }
  const tzRow = await one<{ timezone: string }>(tx, sql`SELECT timezone FROM workspace WHERE id = ${ws}`);
  const timezone = v.timezone ?? tzRow!.timezone;
  try { new Intl.DateTimeFormat("en-GB", { timeZone: timezone }); } catch { throw invalid("That timezone isn't real.", { field: "timezone" }); }
  const [d, t] = v.dtstart.split("T");
  const dtstart = wallClock(d!, t!, timezone);
  if (Number.isNaN(dtstart.getTime()) || localDateString(dtstart, timezone) !== d) throw invalid("That start isn't a date and time.", { field: "dtstart" });
  let calendarId: Id | null = null;
  if (v.calendar) {
    const c = await one<{ id: Id }>(tx, sql`
      SELECT id FROM business_calendar WHERE workspace_id = ${ws} AND archived_at IS NULL AND ${isUuid(v.calendar) ? sql`id = ${v.calendar}` : sql`key = ${v.calendar}`}`);
    if (!c) throw invalid(`No calendar "${v.calendar}".`, { field: "calendar" });
    calendarId = c.id;
  }

  const shape = { workspace_id: ws, lead_amount: v.lead.amount, lead_unit: v.lead.unit, calendar_id: calendarId, timezone };
  // Its fire time may already have passed (it fires on the next tick).
  const next = nextOccurrence(rule, dtstart, timezone, new Date(now.getTime() - 1));
  const fireAt = next ? await fireAtFor(tx, shape, next) : null;
  const id = newId();
  await tx.execute(sql`
    INSERT INTO recurrence_rule (id, workspace_id, board_id, source_record_id, name, rrule, dtstart, timezone, lead_amount, lead_unit,
                                 calendar_id, create_spec, run_as, next_occurrence, next_fire_at, created_by, key, calendar_version_id, calendar_pinned)
    VALUES (${id}, ${ws}, ${board.id}, ${v.sourceRecordId ?? null}, ${v.name}, ${formatRRule(rule)}, ${dtstart.toISOString()}::timestamptz,
            ${timezone}, ${v.lead.amount}, ${v.lead.unit}, ${calendarId}, ${v.create ? JSON.stringify(v.create) : null}::jsonb,
            ${actor.principal.id}, ${next?.toISOString() ?? null}::timestamptz, ${fireAt?.toISOString() ?? null}::timestamptz, ${actor.principal.id},
            ${opts.key ?? null}, ${await currentCalendarVersionId(tx, ws, calendarId)}, true)`);
  return { id, nextOccurrence: next, nextFireAt: fireAt, rrule: formatRRule(rule) };
}

/** Occurrences that fell due while it was inactive are skipped, not fired in a burst. */
export async function resumeRecurrenceRule(tx: Tx, ruleId: Id, now: Date = new Date()): Promise<void> {
  const locked = await one<RuleRow>(tx, sql`SELECT * FROM recurrence_rule WHERE id = ${ruleId} FOR UPDATE`);
  if (!locked) throw notFound("recurrence");
  // Restoring is approved by the rule's board owners, so it re-pins the calendar.
  const rule: RuleRow = { ...locked, calendar_pinned: true, calendar_version_id: await currentCalendarVersionId(tx, locked.workspace_id, locked.calendar_id) };
  const next = nextOccurrence(parseRRule(rule.rrule), toDate(rule.dtstart)!, rule.timezone, new Date(now.getTime() - 1));
  const fireAt = next ? await fireAtFor(tx, rule, next) : null;
  await tx.execute(sql`
    UPDATE recurrence_rule SET active = true, next_occurrence = ${next?.toISOString() ?? null}::timestamptz,
      next_fire_at = ${fireAt?.toISOString() ?? null}::timestamptz, calendar_version_id = ${rule.calendar_version_id}, calendar_pinned = true,
      version = version + 1, updated_at = now()
    WHERE id = ${rule.id}`);
}

const PER_RULE_PER_TICK = 20;

/** Private rules keep their approved version. */
export async function refreshLeads(tx: Tx, ws: Id, calendar: Id | null, includeDefault: boolean): Promise<void> {
  const rules = await rows<RuleRow>(tx, sql`
    SELECT * FROM recurrence_rule WHERE workspace_id = ${ws} AND active AND next_occurrence IS NOT NULL
      AND lead_unit = 'business_days' AND lead_amount > 0
      AND (calendar_id = ${calendar} OR (${includeDefault} AND calendar_id IS NULL))
    ORDER BY id FOR UPDATE`);
  for (const rule of rules) {
    const next = await fireAtFor(tx, rule, toDate(rule.next_occurrence)!);
    if (next.getTime() !== toDate(rule.next_fire_at)?.getTime())
      await tx.execute(sql`UPDATE recurrence_rule SET next_fire_at = ${next.toISOString()}::timestamptz WHERE id = ${rule.id}`);
  }
}

/** Rules whose next occurrence's fire time has come. */
export async function dueRuleIds(tx: Tx, now: Date, limit = 100): Promise<Id[]> {
  return (await rows<{ id: Id }>(tx, sql`
    SELECT id FROM recurrence_rule WHERE active AND next_fire_at <= ${now.toISOString()}::timestamptz
    ORDER BY next_fire_at LIMIT ${limit}`)).map((r) => r.id);
}

async function sourceArchived(tx: Tx, recordId: Id): Promise<boolean> {
  const t = await one<{ object_type_id: Id }>(tx, sql`SELECT object_type_id FROM record_index WHERE id = ${recordId}`);
  if (!t) return true;
  const defs = await loadTypeDefs(tx, t.object_type_id);
  const r = await one<{ archived: boolean }>(tx, sql`SELECT archived_at IS NOT NULL AS archived FROM ${ident(defs.tableName)} WHERE id = ${recordId}`);
  return r?.archived ?? true;
}

async function generate(tx: Tx, rule: RuleRow, occurrence: Date): Promise<{ recordId: Id | null; error: string | null; why?: string }> {
  const spec = rule.create_spec;
  if (!spec) return { recordId: null, error: null };
  try {
    // The owner's authority as it is now: a removed member creates nothing.
    const actor = await loadActor(tx, rule.run_as, { channel: "internal" });
    let sourceTitle = "";
    if (rule.source_record_id) {
      const ref = (await readableRecordRefs(tx, await loadAccessScope(tx, actor), [rule.source_record_id])).get(rule.source_record_id);
      if (!ref) return { recordId: null, error: "source_unreadable" };
      if (await sourceArchived(tx, rule.source_record_id)) return { recordId: null, error: "source_archived" };
      sourceTitle = ref.title;
    }
    const date = localDateString(occurrence, rule.timezone);
    const values: Record<string, unknown> = { ...spec.values };
    if (spec.dueField) values[spec.dueField] = occurrence.toISOString();
    if (spec.linkField && rule.source_record_id) values[spec.linkField] = [rule.source_record_id];
    if (spec.dueField) {
      // A date field takes the local date; a datetime the instant.
      const t = await one<{ type: string }>(tx, sql`
        SELECT f.type FROM field f JOIN board b ON b.object_type_id = f.object_type_id
        WHERE b.id = ${spec.board} AND f.key = ${spec.dueField} AND f.archived_at IS NULL`);
      if (t?.type === "date") values[spec.dueField] = date;
    }
    const title = spec.title.replaceAll("{date}", date).replaceAll("{source}", () => sourceTitle);
    // A savepoint: a refused create leaves the occurrence recorded as failed, not the tick rolled back.
    const rec = await tx.transaction((sp) => createRecord(
      { tx: sp, actor, cause: "automation", causeRef: `recurrence:${rule.id}:${occurrence.toISOString()}` },
      { board: spec.board, title, values },
    ));
    return { recordId: rec.id, error: null };
  } catch (e) {
    if (isDomainError(e)) return { recordId: null, error: e.code, why: e.message };
    throw e;
  }
}

const WHY: Record<string, string> = {
  source_archived: "This record is archived. Restore it, or stop the repeat in Automations.",
  source_unreadable: "Whoever set it up can no longer open this record. Set the repeat up again.",
};

/**
 * With an owner who has left or can't read the record any more, the managers who can. Told once while the
 * reason stays the same.
 */
async function tellFailed(tx: Tx, rule: RuleRow, occurrenceId: Id, occurrence: Date, error: string, why: string | undefined): Promise<void> {
  const before = await one<{ error: string | null }>(tx, sql`
    SELECT error FROM recurrence_occurrence WHERE rule_id = ${rule.id} AND occurrence_at < ${occurrence.toISOString()}::timestamptz ORDER BY occurrence_at DESC LIMIT 1`);
  const id = rule.source_record_id;
  const typeId = id && before?.error !== error && (await typeOfRecord(tx, rule.workspace_id, id));
  if (!id || !typeId) return;
  const defs = await loadTypeDefs(tx, typeId);
  const [rec] = await loadRecords(tx, defs, [id]);
  const anchor = await one<{ id: string | null }>(tx, sql`SELECT max(id)::text AS id FROM record_event WHERE record_id = ${id}`);
  if (!rec || !anchor?.id) return;
  const managers = async () => (await rows<{ id: Id }>(tx, sql`
    SELECT id FROM principal WHERE workspace_id = ${rule.workspace_id} AND kind = 'member' AND role = 'admin' AND deactivated_at IS NULL ORDER BY id`)).map((r) => r.id);
  const system = await loadSystemPrincipal(tx, rule.workspace_id);
  const message = `The repeat "${rule.name}" did not make its record for ${occurrence.toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric", timeZone: rule.timezone })}. ${WHY[error] ?? why ?? ""}`.trim();
  for (const who of (await notifiable(tx, defs, rec.row, rule.run_as)) ? [rule.run_as] : await managers()) {
    if (!(await notifiable(tx, defs, rec.row, who)) || !wantsNotice(await notificationPrefsOf(tx, who), "automation", "inbox")) continue;
    await tx.execute(sql`
      INSERT INTO notification (id, workspace_id, recipient_id, record_id, event_id, kind, message, actor_id, effect_id, sort_key)
      VALUES (${newId()}, ${rule.workspace_id}, ${who}, ${id}, ${anchor.id}, 'automation', ${message}, ${system.id}, ${`recurrence:${occurrenceId}`},
              (SELECT max(id) FROM record_event))`);
    await queuePush(tx, who, id);
  }
}

/** At most PER_RULE_PER_TICK, each once. Returns how many fired. */
export async function fireRule(ruleId: Id, now: Date = new Date()): Promise<number> {
  return withCommandTx(async (tx) => {
    const rule = await one<RuleRow>(tx, sql`SELECT * FROM recurrence_rule WHERE id = ${ruleId} FOR UPDATE SKIP LOCKED`);
    if (!rule || !rule.active) return 0;
    const rr = parseRRule(rule.rrule);
    const dtstart = toDate(rule.dtstart)!;
    let occ = toDate(rule.next_occurrence);
    let fireAt = toDate(rule.next_fire_at);
    let fired = 0;
    let count = rule.occurrence_count;
    // An archived board makes nothing, and a restored one carries on from then.
    const asleep = !!(await one(tx, sql`SELECT 1 FROM board WHERE id = ${rule.board_id} AND archived_at IS NOT NULL`));
    while (occ && fireAt && fireAt.getTime() <= now.getTime() && fired < PER_RULE_PER_TICK) {
      const occId = newId();
      const ins = !asleep && await one<{ id: Id }>(tx, sql`
        INSERT INTO recurrence_occurrence (id, rule_id, occurrence_at, fired_at, status)
        VALUES (${occId}, ${rule.id}, ${occ.toISOString()}::timestamptz, ${now.toISOString()}::timestamptz, 'emitted')
        ON CONFLICT (rule_id, occurrence_at) DO NOTHING RETURNING id`);
      if (ins) {
        const g = await generate(tx, rule, occ);
        if (rule.create_spec) {
          await tx.execute(sql`
            UPDATE recurrence_occurrence SET status = ${g.recordId ? "created" : "failed"}, record_id = ${g.recordId}, error = ${g.error}
            WHERE id = ${occId}`);
          if (g.error) await tellFailed(tx, rule, occId, occ, g.error, g.why);
        }
        await emitTrigger(tx, {
          event: { kind: "recurrence.due", workspaceId: rule.workspace_id, boardId: rule.board_id, recordId: rule.source_record_id, ruleId: rule.id, sourceEventId: `recurrence_occurrence:${occId}` },
          causalRootId: null, depth: 0, actorKind: "automation",
        });
        fired++;
        count++;
      }
      occ = nextOccurrence(rr, dtstart, rule.timezone, occ);
      fireAt = occ ? await fireAtFor(tx, rule, occ) : null;
    }
    await tx.execute(sql`
      UPDATE recurrence_rule SET next_occurrence = ${occ?.toISOString() ?? null}::timestamptz, next_fire_at = ${fireAt?.toISOString() ?? null}::timestamptz,
        occurrence_count = ${count}, version = version + 1, updated_at = now()
      WHERE id = ${rule.id}`);
    return fired;
  });
}
