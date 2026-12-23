import { sql } from "drizzle-orm";
import { notificationPrefsOf } from "@/lib/core/preferences/store";
import { wantsNotice } from "@/lib/core/preferences/keys";
import { loadAccessScope } from "@/lib/access/boards";
import { recordReadPredicate } from "@/lib/access/predicate";
import { notifiable } from "@/lib/core/card/access";
import { loadActor } from "@/lib/access/actor";
import { ident } from "@/lib/core/ddl/manager";
import { loadTypeDefs, typeOfRecord } from "@/lib/core/defs";
import { DomainError, isDomainError, notFound } from "@/lib/core/errors";
import { fieldType, isComputed } from "@/lib/core/fields/registry";
import {
  archiveRecord, createRecord, linkRecords, moveRecordBoard, moveRecordStage, setRecordClientAccount, updateRecord, type CommandContext,
} from "@/lib/core/records/commands";
import { CLIENT_ACCOUNT } from "@/lib/clients/accounts";
import { loadRecords } from "@/lib/core/records/rows";
import { loadGraph } from "@/lib/core/computed/graph";
import { readsAiColumn } from "@/lib/ai/columns/read";
import type { Condition } from "@/lib/core/query/ast";
import type { FieldDef, Id, ObjectTypeDef } from "@/lib/core/types";
import { one, rows, type Tx } from "@/lib/db/tx";
import { newId } from "@/lib/ids";
import type { ActionT, EffectAdapter, EffectContext, EffectOutcome } from "../contract";
import { FOR_EACH_CAP } from "../contract";
import { adapterFor, registerEffectAdapter } from "../engine/adapters";
import { rowMatches } from "../engine/rowcond";
import { readRecordAs, systemRows } from "../engine/subject";
import { mergeDueAlert } from "@/lib/core/reminders/reminders";
import { queuePush } from "@/lib/push/queue";

/**
 * Local effects, EXACTLY ONCE: each runs inside the node's checkpoint transaction, through the ordinary
 * record commands as the automation's service principal, so current permissions are re-checked. Each call
 * is in a savepoint: a refusal rolls back only the action.
 */

type Of<K extends ActionT["kind"]> = Extract<ActionT, { kind: K }>;
const invalid = (m: string, details?: Record<string, unknown>) => new DomainError("validation", m, details);

const cmd = (ctx: EffectContext): CommandContext => ({ tx: ctx.tx, actor: ctx.actor, cause: "automation", causeRef: `run:${ctx.runId}` });

function triggerRecord(ctx: EffectContext): Id {
  if (!ctx.subject.recordId) throw invalid("This automation's trigger has no record to act on.");
  return ctx.subject.recordId;
}
function itemRecord(ctx: EffectContext): Id {
  if (ctx.subject.item?.kind !== "record") throw invalid("`linked` means the current record of a for_each over linked records.");
  return ctx.subject.item.id;
}
/** The record an action without a `target` acts on: the for_each item if it is a record, else the trigger record. */
const subjectRecord = (ctx: EffectContext): Id => (ctx.subject.item?.kind === "record" ? ctx.subject.item.id : triggerRecord(ctx));
const targetOf = (ctx: EffectContext, target: "trigger" | "linked"): Id => (target === "linked" ? itemRecord(ctx) : triggerRecord(ctx));

async function defsOfRecord(tx: Tx, workspaceId: Id, id: Id): Promise<ObjectTypeDef> {
  const t = await typeOfRecord(tx, workspaceId, id);
  if (!t) throw notFound();
  return loadTypeDefs(tx, t);
}

async function fieldValues(ctx: EffectContext, map: Record<string, string>): Promise<{ title: string | null; values: Record<string, unknown> }> {
  const values: Record<string, unknown> = {};
  let title: string | null = null;
  for (const [k, expr] of Object.entries(map)) {
    const v = await ctx.expr(expr);
    if (k === "title") title = v === null || v === undefined ? null : String(v);
    else values[k] = v;
  }
  return { title, values };
}

async function boardType(tx: Tx, workspaceId: Id, boardId: Id): Promise<{ objectTypeId: Id; key: string } | undefined> {
  return one<{ objectTypeId: Id; key: string }>(tx, sql`
    SELECT object_type_id AS "objectTypeId", key FROM board WHERE id = ${boardId} AND workspace_id = ${workspaceId}`);
}

/**
 * `link` is a forward link on `from`'s type, or a link field on the new record's type that targets it (set
 * on create).
 */
async function createLinked(ctx: EffectContext, from: Id, link: string, boardId: Id, title: string, values: Record<string, unknown>): Promise<Id> {
  const fromDefs = await defsOfRecord(ctx.tx, ctx.workspaceId, from);
  const fwd = fromDefs.fields.find((f) => f.key === link && !f.archivedAt && fieldType(f.type).storage === "link");
  const bt = await boardType(ctx.tx, ctx.workspaceId, boardId);
  if (!bt) throw notFound("board");
  if (fwd && !fwd.options.inverseOf) {
    const created = await createRecord(cmd(ctx), { board: boardId, title, values });
    await linkRecords(cmd(ctx), { recordId: from, field: link, targetId: created.id });
    return created.id;
  }
  const newDefs = await loadTypeDefs(ctx.tx, bt.objectTypeId);
  const back = newDefs.fields.find((f) => f.key === link && !f.archivedAt && f.type === "link" && f.options.targetObjectTypeId === fromDefs.id && !f.options.inverseOf);
  if (!back) throw invalid(`"${link}" doesn't link a ${newDefs.name} to a ${fromDefs.name}.`);
  const created = await createRecord(cmd(ctx), { board: boardId, title, values: { ...values, [link]: [from] } });
  return created.id;
}

async function setField(ctx: EffectContext, a: Of<"set_field">): Promise<EffectOutcome> {
  const id = targetOf(ctx, a.target);
  const value = await ctx.expr(a.value);
  if (a.field === CLIENT_ACCOUNT) {
    // By key; re-validates its same-account links.
    if (value !== null && value !== undefined && value !== "" && typeof value !== "string") throw invalid("The client account is set by its key.");
    const r = await setRecordClientAccount(cmd(ctx), { recordId: id, clientAccount: (value as string | null | undefined) || null });
    return { state: "succeeded", output: { recordId: id, field: a.field, value: r.clientAccountId } };
  }
  const r = await updateRecord(cmd(ctx), { recordId: id, set: { [a.field]: value } });
  return { state: "succeeded", output: { recordId: id, field: a.field, value: r.values[a.field] ?? null } };
}

async function clearField(ctx: EffectContext, a: Of<"clear_field">): Promise<EffectOutcome> {
  const id = targetOf(ctx, a.target);
  if (a.field === CLIENT_ACCOUNT) {
    await setRecordClientAccount(cmd(ctx), { recordId: id, clientAccount: null });
    return { state: "succeeded", output: { recordId: id, field: a.field, value: null } };
  }
  await updateRecord(cmd(ctx), { recordId: id, clear: [a.field] });
  return { state: "succeeded", output: { recordId: id, field: a.field, value: null } };
}

async function moveStage(ctx: EffectContext, a: Of<"move_stage">): Promise<EffectOutcome> {
  const id = subjectRecord(ctx);
  const defs = await defsOfRecord(ctx.tx, ctx.workspaceId, id);
  // With none named, the first status holding the stage moves.
  const field = defs.fields.find((f) => f.type === "status" && !f.archivedAt && (!a.field || f.key === a.field) && (defs.stages.get(f.id) ?? []).some((s) => s.key === a.stage && !s.archivedAt));
  if (!field) throw invalid(a.field ? `${defs.name} has no stage "${a.stage}" in "${a.field}".` : `${defs.name} has no stage "${a.stage}".`);
  await moveRecordStage(cmd(ctx), { recordId: id, statusField: field.key, stage: a.stage });
  return { state: "succeeded", output: { recordId: id, field: field.key, stage: a.stage } };
}

async function moveBoard(ctx: EffectContext, a: Of<"move_board">): Promise<EffectOutcome> {
  const id = subjectRecord(ctx);
  await moveRecordBoard(cmd(ctx), { recordId: id, toBoard: a.board });
  return { state: "succeeded", output: { recordId: id, board: a.board } };
}

async function create(ctx: EffectContext, a: Of<"create_record">): Promise<EffectOutcome> {
  const bt = await boardType(ctx.tx, ctx.workspaceId, a.board);
  if (!bt) throw notFound("board");
  const defs = await loadTypeDefs(ctx.tx, bt.objectTypeId);
  if (defs.key !== a.objectType) throw invalid(`That board holds ${defs.name} records, not ${a.objectType}.`);
  const { title, values } = await fieldValues(ctx, a.fields);
  const r = await createRecord(cmd(ctx), { board: a.board, title: title ?? `New ${defs.name}`, values });
  return { state: "succeeded", output: { createdRecordId: r.id } };
}

async function createLinkedRecord(ctx: EffectContext, a: Of<"create_linked_record">): Promise<EffectOutcome> {
  const from = subjectRecord(ctx);
  const { title, values } = await fieldValues(ctx, a.fields);
  const bt = await boardType(ctx.tx, ctx.workspaceId, a.board);
  if (!bt) throw notFound("board");
  const defs = await loadTypeDefs(ctx.tx, bt.objectTypeId);
  const make = (c: EffectContext) => createLinked(c, from, a.link, a.board, title ?? `New ${defs.name}`, values);
  if (!a.once) return { state: "succeeded", output: { recordId: from, createdRecordId: await make(ctx) } };
  // The field's unique index decides, so two runs at once make one record, and an archived one still counts.
  const id = values[a.once] === null || values[a.once] === undefined ? await make(ctx) : await unlessTaken(ctx.tx, a.once, (tx) => make({ ...ctx, tx }));
  return { state: "succeeded", output: id ? { recordId: from, createdRecordId: id } : { recordId: from, already: true } };
}

/**
 * In a savepoint of its own; null, with nothing written, when another record holds its value for the
 * unique `field`.
 */
export async function unlessTaken(tx: Tx, field: string, make: (tx: Tx) => Promise<Id>): Promise<Id | null> {
  try {
    return await tx.transaction((sp) => make(sp as Tx));
  } catch (e) {
    if (isDomainError(e) && e.code === "unique_violation" && e.details?.field === field) return null;
    throw e;
  }
}

/** Writable stored values only, in API form. */
function copyableValues(defs: ObjectTypeDef, values: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const f of defs.fields) {
    const st = fieldType(f.type).storage;
    if (f.archivedAt || isComputed(f) || st === "none" || st === "link" || f.type === "file" || f.isUnique) continue;
    const v = values[f.key];
    if (v !== null && v !== undefined && !(Array.isArray(v) && !v.length)) out[f.key] = v;
  }
  return out;
}

async function duplicate(ctx: EffectContext, a: Of<"duplicate">): Promise<EffectOutcome> {
  const id = subjectRecord(ctx);
  const src = await readRecordAs(ctx.tx, ctx.actor, id);
  const values = copyableValues(src.defs, Object.fromEntries(src.defs.fields.map((f) => [f.key, src.object[f.key]])));
  const r = await createRecord(cmd(ctx), { board: a.board ?? String(src.object.board), title: String(src.object.title), values });
  return { state: "succeeded", output: { recordId: id, createdRecordId: r.id } };
}

async function archive(ctx: EffectContext): Promise<EffectOutcome> {
  const id = subjectRecord(ctx);
  await archiveRecord(cmd(ctx), { recordId: id });
  return { state: "succeeded", output: { recordId: id } };
}

type Assignee = Of<"assign">["to"];

/** `assign` takes people and agents; a notice takes people only. */
async function activeTeamMembers(tx: Tx, workspaceId: Id, teamId: Id, opts: { agents: boolean }): Promise<Id[]> {
  const r = await rows<{ id: Id }>(tx, sql`
    SELECT p.id FROM team t JOIN team_member tm ON tm.team_id = t.id JOIN principal p ON p.id = tm.principal_id
    WHERE t.id = ${teamId} AND t.workspace_id = ${workspaceId} AND t.archived_at IS NULL
      AND p.deactivated_at IS NULL AND p.kind IN ('member','guest'${opts.agents ? sql`,'agent'` : sql``})
    ORDER BY p.id`);
  return r.map((x) => x.id);
}

async function teamByKey(tx: Tx, workspaceId: Id, key: string): Promise<Id> {
  const t = await one<{ id: Id }>(tx, sql`SELECT id FROM team WHERE workspace_id = ${workspaceId} AND key = ${key} AND archived_at IS NULL`);
  if (!t) throw invalid(`There's no team "${key}".`);
  return t.id;
}

async function automationOf(tx: Tx, runId: Id): Promise<Id> {
  return (await one<{ automation_id: Id }>(tx, sql`SELECT automation_id FROM automation_run WHERE id = ${runId}`))!.automation_id;
}

/**
 * `role` names a TEAM by key and takes its first active member; `round_robin` rotates under a row lock, so
 * concurrent runs never pick the same next person; `least_loaded` picks the fewest open records of this
 * type (ties by id).
 */
async function resolveAssignee(ctx: EffectContext, defs: ObjectTypeDef, field: FieldDef, recordId: Id, to: Assignee): Promise<Id | null> {
  const { tx, workspaceId } = ctx;
  switch (to.by) {
    case "user": return to.principal;
    case "role": {
      const [first] = await activeTeamMembers(tx, workspaceId, await teamByKey(tx, workspaceId, to.role), { agents: true });
      return first ?? null;
    }
    case "round_robin": {
      const members = await activeTeamMembers(tx, workspaceId, to.team, { agents: true });
      if (!members.length) return null;
      const automationId = await automationOf(tx, ctx.runId);
      await tx.execute(sql`
        INSERT INTO automation_assign_cursor (automation_id, field_id, team_id, last_principal_id)
        VALUES (${automationId}, ${field.id}, ${to.team}, ${members[members.length - 1]!})
        ON CONFLICT DO NOTHING`);
      const cur = await one<{ last: Id }>(tx, sql`
        SELECT last_principal_id AS last FROM automation_assign_cursor
        WHERE automation_id = ${automationId} AND field_id = ${field.id} AND team_id = ${to.team} FOR UPDATE`);
      const next = members.find((m) => m > cur!.last) ?? members[0]!;
      await tx.execute(sql`
        UPDATE automation_assign_cursor SET last_principal_id = ${next}
        WHERE automation_id = ${automationId} AND field_id = ${field.id} AND team_id = ${to.team}`);
      return next;
    }
    case "least_loaded": {
      const members = await activeTeamMembers(tx, workspaceId, to.team, { agents: true });
      if (!members.length) return null;
      const statuses = defs.fields.filter((f) => f.type === "status" && f.columnName && !f.archivedAt);
      const closed = statuses.flatMap((f) => (defs.stages.get(f.id) ?? []).filter((s) => s.category === "done" || s.category === "cancelled").map((s) => ({ col: f.columnName!, id: s.id })));
      const open = closed.length ? sql`AND NOT (${sql.join(closed.map((c) => sql`r.${ident(c.col)} = ${c.id}::uuid`), sql` OR `)})` : sql``;
      const holds = field.columnName
        ? sql`r.${ident(field.columnName)} = m.id`
        : sql`EXISTS (SELECT 1 FROM record_multi x WHERE x.record_id = r.id AND x.field_id = ${field.id}::uuid AND x.value = m.id)`;
      const scope = await loadAccessScope(tx, ctx.actor);
      const r = await one<{ id: Id }>(tx, sql`
        SELECT m.id FROM unnest(ARRAY[${sql.join(members.map((m) => sql`${m}`), sql`, `)}]::uuid[]) AS m(id)
        ORDER BY (SELECT count(*) FROM ${ident(defs.tableName)} r
                  WHERE ${holds} AND r.archived_at IS NULL AND r.id <> ${recordId} ${open} AND ${recordReadPredicate(scope, defs, "r")}),
                 m.id
        LIMIT 1`);
      return r?.id ?? null;
    }
    case "person_field": {
      const src = await readRecordAs(tx, ctx.actor, recordId);
      const v = src.object[to.field];
      if (v === undefined) throw invalid(`"${to.field}" isn't a field of ${defs.name}.`);
      // A suggestion is no assignment until a person accepts it, however the field reads it now.
      const from = defs.fields.find((f) => f.key === to.field);
      if (from && readsAiColumn(await loadGraph(tx, workspaceId), from.id))
        throw invalid(`"${to.field}" reads an AI suggestion, which becomes an assignment only when a person accepts it.`, { reason: "ai_target" });
      return typeof v === "string" ? v : Array.isArray(v) && typeof v[0] === "string" ? v[0] : null;
    }
  }
}

async function assign(ctx: EffectContext, a: Of<"assign">): Promise<EffectOutcome> {
  const id = subjectRecord(ctx);
  const defs = await defsOfRecord(ctx.tx, ctx.workspaceId, id);
  const field = defs.fields.find((f) => f.key === a.field && !f.archivedAt);
  if (!field || (field.type !== "person" && field.type !== "people")) throw invalid(`"${a.field}" isn't a person field of ${defs.name}.`);
  const who = await resolveAssignee(ctx, defs, field, id, a.to);
  if (!who) throw invalid("Nobody is available to assign.", { field: a.field });
  const gone = await one<{ name: string }>(ctx.tx, sql`SELECT name FROM principal WHERE id = ${who} AND deactivated_at IS NOT NULL`);
  if (gone) throw invalid(`${gone.name} no longer has access, so the work can't be theirs.`, { field: a.field });
  let value: unknown = who;
  if (field.type === "people") {
    const cur = (await readRecordAs(ctx.tx, ctx.actor, id)).object[field.key];
    const list = Array.isArray(cur) ? (cur as Id[]) : [];
    value = list.includes(who) ? list : [...list, who];
  }
  await updateRecord(cmd(ctx), { recordId: id, set: { [field.key]: value } });
  return { state: "succeeded", output: { recordId: id, field: field.key, assigned: who } };
}

/** One sub-record per item, on the first board of the first fitting type that the automation is granted. */
export async function checklistBoard(tx: Tx, principalId: Id, parentTypeId: Id): Promise<Id | null> {
  return (await one<{ board_id: Id }>(tx, sql`
    SELECT g.board_id FROM automation_grant g JOIN board b ON b.id = g.board_id JOIN object_type t ON t.id = b.object_type_id
    WHERE g.principal_id = ${principalId} AND b.archived_at IS NULL AND t.archived_at IS NULL
      AND ${parentTypeId}::uuid = ANY(t.allowed_parent_type_ids) AND g.preset IN ('edit_all','edit_content')
    ORDER BY t.key, b.key LIMIT 1`))?.board_id ?? null;
}

async function createChecklist(ctx: EffectContext, a: Of<"create_checklist">): Promise<EffectOutcome> {
  const parent = subjectRecord(ctx);
  const pdefs = await defsOfRecord(ctx.tx, ctx.workspaceId, parent);
  const target = await checklistBoard(ctx.tx, ctx.actor.principal.id, pdefs.id);
  if (!target) throw invalid(`No board this automation may add to holds records that sit under a ${pdefs.name}.`);
  // An item is a record too: "when a record comes to match, add a checklist" would give each item a checklist of its own.
  const isItem = await one(ctx.tx, sql`
    SELECT 1 FROM automation_run me JOIN automation_run r ON r.causal_root = me.causal_root AND r.automation_id = me.automation_id
      JOIN effect e ON e.run_id = r.id AND e.action_kind = 'create_checklist'
    WHERE me.id = ${ctx.runId} AND (e.output->'createdRecordIds') @> to_jsonb(${parent}::text) LIMIT 1`);
  if (isItem) return { state: "succeeded", output: { recordId: parent, createdRecordIds: [] } };
  const created: Id[] = [];
  for (const item of a.items) {
    const title = String(await ctx.expr(item));
    created.push((await createRecord({ ...cmd(ctx), checklistItem: true }, { board: target, title, parentId: parent })).id);
  }
  return { state: "succeeded", output: { recordId: parent, createdRecordIds: created } };
}

/**
 * One linked record per live system row matching `where` (cap 500, oldest first), all in this one
 * transaction.
 */
async function createFromRows(ctx: EffectContext, a: Of<"create_from_rows">): Promise<EffectOutcome> {
  const from = subjectRecord(ctx);
  await readRecordAs(ctx.tx, ctx.actor, from); // the rows are readable iff their record is
  const all = await systemRows(ctx.tx, a.source, { recordId: from });
  const picked = all.filter((r) => rowMatches(a.where as Condition | undefined, r));
  if (picked.length > FOR_EACH_CAP) throw invalid(`That's ${picked.length} rows; the limit is ${FOR_EACH_CAP}.`);
  const bt = await boardType(ctx.tx, ctx.workspaceId, a.board);
  if (!bt) throw notFound("board");
  const defs = await loadTypeDefs(ctx.tx, bt.objectTypeId);
  const created: Id[] = [];
  for (const row of picked) {
    const rowCtx: EffectContext = { ...ctx, expr: (v) => ctx.expr(v, { row }) };
    const { title, values } = await fieldValues(rowCtx, a.mapping);
    created.push(await createLinked(ctx, from, a.link, a.board, title ?? `${defs.name} from ${a.source === "time_entry" ? "time" : "booking"}`, values));
  }
  return { state: "succeeded", output: { recordId: from, rows: picked.map((r) => r.id), createdRecordIds: created } };
}

type NotifyTo = Of<"notify">["to"][number];

export async function recipients(ctx: EffectContext, recordId: Id, to: NotifyTo[]): Promise<Id[]> {
  const out = new Set<Id>();
  for (const t of to) {
    if (t.by === "user") out.add(t.principal);
    else if (t.by === "role") for (const m of (await activeTeamMembers(ctx.tx, ctx.workspaceId, await teamByKey(ctx.tx, ctx.workspaceId, t.role), { agents: false })).slice(0, 1)) out.add(m);
    else if (t.by === "round_robin" || t.by === "least_loaded") for (const m of await activeTeamMembers(ctx.tx, ctx.workspaceId, t.team, { agents: false })) out.add(m);
    else {
      const v = (await readRecordAs(ctx.tx, ctx.actor, recordId)).object[t.field];
      for (const x of Array.isArray(v) ? v : [v]) if (typeof x === "string") out.add(x);
    }
  }
  return [...out];
}

/** An automation that waited comes after the SLA told its people itself (sla/clock.ts tellSla): one deadline, one notice each. */
export async function toldBySla(ctx: EffectContext, who: Id): Promise<boolean> {
  return !!(await one(ctx.tx, sql`
    SELECT 1 FROM automation_run r JOIN notification n ON n.recipient_id = ${who} AND n.record_id = r.record_id AND n.created_at >= r.started_at
      AND n.effect_id LIKE 'sla:' || (r.event->>'clockId') || ':' || (r.event->>'target') || ':%:' || CASE r.event->>'kind' WHEN 'sla.breached' THEN 'breached' WHEN 'sla.warning' THEN 'warning' END
    WHERE r.id = ${ctx.runId}`));
}

/**
 * Exactly once: one notification per recipient who can read the record NOW, unique per (recipient,
 * effect). The inbox re-checks on every read.
 */
export async function notifyInApp(ctx: EffectContext, a: Of<"notify">): Promise<EffectOutcome> {
  if (a.channel !== "in_app") throw new DomainError("validation", "Email notices need the email adapter.", { reason: "adapter_unavailable" });
  const id = subjectRecord(ctx);
  // The message may quote the trigger record AND the for_each item: a recipient must be able to read both.
  const readers: Array<{ defs: ObjectTypeDef; row: NonNullable<Awaited<ReturnType<typeof loadRecords>>[number]>["row"] }> = [];
  for (const rid of new Set([id, ...(ctx.subject.recordId ? [ctx.subject.recordId] : [])])) {
    const defs = await defsOfRecord(ctx.tx, ctx.workspaceId, rid);
    const [rec] = await loadRecords(ctx.tx, defs, [rid]);
    if (!rec) throw notFound();
    await readRecordAs(ctx.tx, ctx.actor, rid); // the automation must be able to read it too
    readers.push({ defs, row: rec.row });
  }
  const clean = (v: unknown) => String(v ?? "").replace(/[\r\n\t]+/g, " ").trim().slice(0, 1000);
  if (!clean(await ctx.expr(a.message))) throw invalid("The notice is empty.");
  const anchor = await one<{ id: string }>(ctx.tx, sql`SELECT max(id)::text AS id FROM record_event WHERE record_id = ${id}`);
  const sent: Id[] = [];
  for (const who of await recipients(ctx, id, a.to)) {
    let ok = true;
    for (const r of readers) if (ok && !(await notifiable(ctx.tx, r.defs, r.row, who))) ok = false;
    if (!ok) continue;
    // Unless they turned automation notices off.
    if (!wantsNotice(await notificationPrefsOf(ctx.tx, who), "automation", "inbox")) continue;
    if (await toldBySla(ctx, who)) continue;
    const message = clean(await ctx.expr(a.message, await recipientView(ctx, who)));
    if (!message) continue;
    // A simultaneous due alert shares the reminder’s inbox entry.
    if (await mergeDueAlert(ctx.tx, { runId: ctx.runId, recipientId: who, recordId: id, message, actorId: ctx.actor.principal.id, effectId: ctx.effectId })) {
      sent.push(who);
      await queuePush(ctx.tx, who, id);
      continue;
    }
    const r = await rows(ctx.tx, sql`
      INSERT INTO notification (id, workspace_id, recipient_id, record_id, event_id, kind, message, actor_id, effect_id)
      VALUES (${newId()}, ${ctx.workspaceId}, ${who}, ${id}, ${anchor!.id}, 'automation', ${message}, ${ctx.actor.principal.id}, ${ctx.effectId})
      ON CONFLICT (recipient_id, effect_id) WHERE effect_id IS NOT NULL DO NOTHING RETURNING id`);
    if (r.length) { sent.push(who); await queuePush(ctx.tx, who, id); }
  }
  return { state: "succeeded", output: { recordId: id, notified: sent.length } };
}

/**
 * What a notice may quote for ONE recipient: the automation's view of the records, with every value the
 * recipient's own read hides blanked.
 */
export async function recipientView(ctx: EffectContext, who: Id): Promise<Record<string, Record<string, unknown>>> {
  const recipient = await loadActor(ctx.tx, who, { channel: "ui" });
  const out: Record<string, Record<string, unknown>> = {};
  const views: Array<[string, Id | null]> = [["record", ctx.subject.recordId], ["item", ctx.subject.item?.kind === "record" ? ctx.subject.item.id : null]];
  for (const [head, rid] of views) {
    if (!rid) continue;
    const mine = (await readRecordAs(ctx.tx, ctx.actor, rid)).object;
    let theirs: Record<string, unknown> | null = null;
    try { theirs = (await readRecordAs(ctx.tx, recipient, rid)).object; } catch { theirs = null; }
    out[head] = Object.fromEntries(Object.entries(mine).map(([k, v]) => [k, theirs && theirs[k] !== null && theirs[k] !== undefined ? v : null]));
  }
  return out;
}

function local<K extends ActionT["kind"]>(kinds: K[], run: (ctx: EffectContext, a: Of<K>) => Promise<EffectOutcome>): EffectAdapter<K> {
  return { kinds, guarantee: "exactly_once", execute: (ctx, a) => run(ctx, a as Of<K>) };
}

export const LOCAL_ADAPTERS: EffectAdapter[] = [
  local(["set_field"], setField),
  local(["clear_field"], clearField),
  local(["move_stage"], moveStage),
  local(["move_board"], moveBoard),
  local(["create_record"], create),
  local(["create_linked_record"], createLinkedRecord),
  local(["duplicate"], duplicate),
  local(["archive"], archive),
  local(["assign"], assign),
  local(["create_checklist"], createChecklist),
  local(["create_from_rows"], createFromRows),
  local(["notify"], notifyInApp),
] as EffectAdapter[];

export function registerLocalAdapters(): void {
  for (const a of LOCAL_ADAPTERS) {
    // An adapter that extends a local kind (the email notify) is kept.
    if (a.kinds.some((k) => { const cur = adapterFor(k); return cur && !LOCAL_ADAPTERS.includes(cur); })) continue;
    registerEffectAdapter(a);
  }
}
