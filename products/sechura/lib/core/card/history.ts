import { sql } from "drizzle-orm";
import type { Actor } from "@/lib/access/actor";
import type { AccessScope } from "@/lib/access/boards";
import { canReadRecord, recordAccessView } from "@/lib/access/decision";
import { one, rows, toDate, type Tx } from "@/lib/db/tx";
import { rulesFor } from "@/lib/access/rules/decide";
import { isUuid } from "@/lib/ids";
import { loadTypeDefs, typeOfRecord } from "../defs";
import { DomainError } from "../errors";
import { fieldType, isComputed } from "../fields/registry";
import { hiddenSets } from "../computed/sources";
import type { EventAttr, RecordEventKind } from "../records/events";
import { loadRecords, toApi } from "../records/rows";
import type { Channel, EventCause, Id, ObjectTypeDef, PrincipalKind } from "../types";
import { commentViewFrom, visibilitiesFor, type CommentView } from "./comments";
import { readableCard } from "./access";
import type { SuiteOrigin } from "@/lib/automations/contract";
import { sourceLink } from "@/lib/suite-events/source";

export type HistoryChange =
  | { field: string; before: unknown; after: unknown }
  | { attr: EventAttr; before: unknown; after: unknown };

export interface ActivityEntry {
  eventId: number; kind: RecordEventKind; at: Date;
  principalId: Id; principalName: string; principalKind: PrincipalKind; channel: Channel; cause: EventCause;
  changes: HistoryChange[];
  /** Set on `commented` entries. */
  comment?: CommentView;
  /** Set on `comment_changed` entries (gap 4): what happened to which update. Reactions aren't history and never appear. */
  update?: { action: "edited" | "deleted" | "ticked" | "pinned" | "unpinned"; commentId: Id };
  /**
   * Only when the reader can read that record, or (`deleted`) it was deleted for good from a board they hold
   * a grant on.
   */
  duplicatedFrom?: { id: Id; displayId: string; deleted?: true };
  /**
   * For a record an automation made from a suite event: the record the event was about, and its address in
   * that app. Only where this server knows that address.
   */
  madeFrom?: { app: string; what: string; href: string };
  /**
   * Records deleted for good since, by the display id their tombstone keeps. Only tombstones of boards the
   * reader holds a grant on.
   */
  deletedRecords?: Array<{ id: Id; displayId: string }>;
  /**
   * The entry's duration and its field by key, when the reader may see that field. An entry deleted since
   * still says it.
   */
  time?: { seconds: number; field: string };
}

/** One page, newest first. Pass `nextBefore` as `before` for the next page; null means the scan ran out. */
export interface ActivityPage { entries: ActivityEntry[]; nextBefore: number | null }

export const ACTIVITY_DEFAULT_LIMIT = 50;
export const ACTIVITY_MAX_LIMIT = 200;

/**
 * `not_found` when the actor can't read the record. What the reader can't see is left out, never masked:
 * hidden fields, unreadable linked records, comments of a visibility they can't see. An event left with
 * nothing to show is dropped, so a page can come back short: page on `nextBefore` (the last event
 * SCANNED).
 * Values are in API form: status as stage keys, choices as ids.
 */
export function recordActivity(
  tx: Tx, actor: Actor, recordId: Id, opts: { limit?: number; before?: number } = {},
): Promise<ActivityPage> {
  return scan(tx, actor, recordId, null, opts);
}

/** By key, archived fields included. */
export function fieldHistory(
  tx: Tx, actor: Actor, recordId: Id, field: string, opts: { limit?: number; before?: number } = {},
): Promise<ActivityPage> {
  return scan(tx, actor, recordId, field, opts);
}

async function scan(
  tx: Tx, actor: Actor, recordId: Id, fieldKey: string | null, opts: { limit?: number; before?: number },
): Promise<ActivityPage> {
  const { scope, defs, rec } = await readableCard(tx, actor, recordId);
  const limit = Math.min(Math.max(Math.trunc(opts.limit ?? ACTIVITY_DEFAULT_LIMIT), 1), ACTIVITY_MAX_LIMIT);
  let fieldId: Id | null = null;
  if (fieldKey !== null) {
    const f = defs.fields.find((x) => x.key === fieldKey);
    // A field hidden from the reader has no history for them: answered like an unknown field.
    if (!f || scope.rules.hidden.has(f.id)) throw new DomainError("validation", `"${fieldKey}" isn't a field of ${defs.name}.`, { field: fieldKey });
    fieldId = f.id;
  }
  const before = Number.isSafeInteger(opts.before) ? opts.before! : null;
  const events = await rows<Record<string, unknown>>(tx, sql`
    SELECT e.*, p.name AS principal_name FROM record_event e JOIN principal p ON p.id = e.principal_id
    WHERE e.record_id = ${rec.row.id}
      ${before !== null ? sql`AND e.id < ${before}` : sql``}
      ${fieldId ? sql`AND EXISTS (SELECT 1 FROM record_event_field ef WHERE ef.event_id = e.id AND ef.field_id = ${fieldId})` : sql``}
    ORDER BY e.id DESC LIMIT ${limit}`);
  if (!events.length) return { entries: [], nextBefore: null };
  const nextBefore = events.length === limit ? Number(events.at(-1)!.id) : null;
  return { entries: await describeEvents(tx, scope, defs, events, fieldId), nextBefore };
}

/**
 * The one set of visibility rules for the card's feed and a board's activity. `rows` are newest first, all
 * on records of `defs`' type the reader can read. `fieldId`: only that field's changes.
 */
export async function describeEvents(
  tx: Tx, scope: AccessScope, defs: ObjectTypeDef, events: Array<Record<string, unknown>>, fieldId: Id | null, seen: Visibility = new Visibility(tx, scope),
): Promise<ActivityEntry[]> {
  if (!events.length) return [];
  const actor = scope.actor;
  const ids = `{${events.map((e) => String(e.id)).join(",")}}`;
  const recordIds = `{${[...new Set(events.map((e) => String(e.record_id)))].join(",")}}`;

  const byEvent = new Map<number, Array<Record<string, unknown>>>();
  for (const r of await rows<Record<string, unknown>>(tx, sql`
    SELECT * FROM record_event_field WHERE event_id = ANY(${ids}::bigint[]) ORDER BY id`)) {
    const k = Number(r.event_id);
    byEvent.set(k, [...(byEvent.get(k) ?? []), r]);
  }
  const comments = new Map<number, CommentView>();
  const updates = new Map<number, NonNullable<ActivityEntry["update"]>>();
  if (!fieldId) {
    const vis = visibilitiesFor(actor.principal.kind);
    for (const u of await rows<{ event_id: string; comment_id: Id; action: string; visibility: string }>(tx, sql`
      SELECT cc.event_id::text, cc.comment_id, cc.action, c.visibility FROM comment_change cc JOIN comment c ON c.id = cc.comment_id
      WHERE cc.event_id = ANY(${ids}::bigint[]) AND cc.action <> 'reacted'`)) {
      if (vis.includes(u.visibility as "internal")) updates.set(Number(u.event_id), { action: u.action as "edited", commentId: u.comment_id });
    }
  }
  if (!fieldId) {
    const vis = visibilitiesFor(actor.principal.kind);
    for (const c of await rows<Record<string, unknown>>(tx, sql`
      SELECT c.*, p.name AS author_name, p.kind AS author_kind FROM comment c JOIN principal p ON p.id = c.author_id
      WHERE c.event_id = ANY(${ids}::bigint[])`)) {
      const view = commentViewFrom(c);
      if (vis.includes(view.visibility)) comments.set(view.eventId, view);
    }
  }

  const logged = new Map<string, { seconds: number; field: string }>();
  const entryIds = events.flatMap((e) => (e.kind === "time_logged" && typeof e.cause_ref === "string" && e.cause_ref.startsWith("time_entry:") && isUuid(e.cause_ref.slice(11)) ? [e.cause_ref.slice(11)] : []));
  if (entryIds.length && !fieldId) {
    for (const t of await rows<{ id: Id; duration_s: number | null; field_id: Id }>(tx, sql`
      SELECT id, duration_s, field_id FROM time_entry WHERE record_id = ANY(${recordIds}::uuid[]) AND id = ANY(${`{${entryIds.join(",")}}`}::uuid[])`)) {
      const f = defs.fields.find((x) => x.id === t.field_id);
      if (t.duration_s !== null && f && !scope.rules.hidden.has(f.id)) logged.set(t.id, { seconds: t.duration_s, field: f.key });
    }
  }

  // Each side of a computed change is checked against ITS OWN value version's sources, live. A change with
  // either side hidden is left out.
  const provenance = new Map<string, { before: string | null; after: string | null }>();
  for (const p of await rows<{ event_id: string; field_id: Id; before_set: string | null; after_set: string | null }>(tx, sql`
    SELECT event_id::text, field_id, before_set::text, after_set::text FROM computed_event_source WHERE event_id = ANY(${ids}::bigint[])`))
    provenance.set(`${p.event_id}:${p.field_id}`, { before: p.before_set, after: p.after_set });
  const hidden = await hiddenSets(tx, scope, [...provenance.values()].flatMap((p) => [p.before, p.after]).filter((x): x is string => !!x));
  const computedShown = (eventId: number, fieldId: Id) => {
    const p = provenance.get(`${eventId}:${fieldId}`);
    return !!p && !(p.before && hidden.has(p.before)) && !(p.after && hidden.has(p.after));
  };

  // The run keeps the suite event's `origin`.
  const madeFrom = new Map<string, NonNullable<ActivityEntry["madeFrom"]>>();
  const runIds = events.flatMap((e) => (e.kind === "created" && e.cause === "automation" && typeof e.cause_ref === "string" && e.cause_ref.startsWith("run:") && isUuid(e.cause_ref.slice(4)) ? [e.cause_ref.slice(4)] : []));
  if (runIds.length && !fieldId) {
    for (const r of await rows<{ id: Id; origin: SuiteOrigin }>(tx, sql`
      SELECT id, event->'origin' AS origin FROM automation_run WHERE id = ANY(${`{${[...new Set(runIds)].join(",")}}`}::uuid[]) AND event ? 'origin'`)) {
      const link = sourceLink(r.origin);
      if (link) madeFrom.set(r.id, link);
    }
  }

  const out: ActivityEntry[] = [];
  for (const e of events) {
    const eventId = Number(e.id);
    const kind = e.kind as RecordEventKind;
    if (kind === "time_logged" && String(e.cause_ref).startsWith("timer:")) continue; // a timer started: nothing logged yet
    const fieldRows = byEvent.get(eventId) ?? [];
    const changes: HistoryChange[] = [];
    for (const r of fieldRows) {
      if (r.attr) {
        if (fieldId) continue;
        const attr = r.attr as EventAttr;
        changes.push({ attr, before: await seen.attr(attr, r.before), after: await seen.attr(attr, r.after) });
        continue;
      }
      if (fieldId && r.field_id !== fieldId) continue;
      // Omitted, not masked; an event left with nothing shown goes.
      if (scope.rules.hidden.has(r.field_id as Id)) continue;
      const cf = defs.fields.find((x) => x.id === r.field_id);
      if (cf && isComputed(cf) && !computedShown(eventId, cf.id)) continue;
      const change = await fieldChange(defs, seen, r);
      if (change) changes.push(change);
    }
    if (fieldRows.length > 0 && changes.length === 0) continue;
    const comment = comments.get(eventId);
    if (kind === "commented" && !comment) continue;
    const update = updates.get(eventId);
    if (kind === "comment_changed" && !update) continue;
    const ref = typeof e.cause_ref === "string" && kind === "created" && e.cause_ref.startsWith("duplicate:") ? e.cause_ref.slice(10) : null;
    const duplicatedFrom = ref ? await seen.displayIdOf(ref) : null;
    const gone = [...new Set([...changes.flatMap((c) => ("field" in c ? [c.before, c.after] : [])).flatMap((v) => (Array.isArray(v) ? v : [v])), ref])]
      .filter((x): x is Id => typeof x === "string" && seen.isDeleted(x));
    const time = kind === "time_logged" && typeof e.cause_ref === "string" ? logged.get(e.cause_ref.slice(11)) : undefined;
    out.push({
      eventId, kind, at: toDate(e.created_at)!,
      principalId: e.principal_id as Id, principalName: e.principal_name as string,
      principalKind: e.principal_kind as PrincipalKind, channel: e.channel as Channel, cause: e.cause as EventCause,
      changes, ...(comment ? { comment } : {}), ...(update ? { update } : {}),
      ...(ref && duplicatedFrom ? { duplicatedFrom: { id: ref, displayId: duplicatedFrom, ...(seen.isDeleted(ref) ? { deleted: true as const } : {}) } } : {}),
      ...(time ? { time } : {}),
      ...(kind === "created" && typeof e.cause_ref === "string" && madeFrom.has(e.cause_ref.slice(4)) ? { madeFrom: madeFrom.get(e.cause_ref.slice(4))! } : {}),
      ...(gone.length ? { deletedRecords: gone.map((id) => ({ id, displayId: seen.deletedDisplayId(id)! })) } : {}),
    });
  }
  return out;
}

async function fieldChange(defs: ObjectTypeDef, seen: Visibility, r: Record<string, unknown>): Promise<HistoryChange | null> {
  const f = defs.fields.find((x) => x.id === r.field_id);
  if (!f) return null;
  if (fieldType(f.type).storage === "link") {
    const before = await seen.records(r.before);
    const after = await seen.records(r.after);
    const hidden = (raw: unknown, shown: unknown) => raw !== null && raw !== undefined && shown === undefined;
    if (hidden(r.before, before) || hidden(r.after, after)) return null;
    return { field: f.key, before: before ?? null, after: after ?? null };
  }
  const shown = (v: unknown) => (v === null || v === undefined ? null : toApi(defs, f, v));
  return { field: f.key, before: shown(r.before), after: shown(r.after) };
}

/**
 * Per-request memo of what the reader can see. A record deleted for good shows as its tombstone: a display
 * id, never a title.
 */
export class Visibility {
  private recordsSeen = new Map<Id, boolean>();
  constructor(private tx: Tx, private scope: AccessScope) {}

  private shownIds = new Map<Id, string>();
  private titles = new Map<Id, string>();
  private tombstones = new Map<Id, string>();

  /** A record's display id when the reader can read it (or its tombstone), else null. */
  async displayIdOf(id: Id): Promise<string | null> {
    return (await this.record(id)) ? this.shownIds.get(id) ?? this.tombstones.get(id) ?? null : null;
  }

  /** Call after `record(id)`. */
  isDeleted(id: Id): boolean { return this.tombstones.has(id); }
  deletedDisplayId(id: Id): string | undefined { return this.tombstones.get(id); }
  refs(): Record<Id, { displayId: string; title?: string; deleted?: true }> {
    const out: Record<Id, { displayId: string; title?: string; deleted?: true }> = {};
    for (const [id, displayId] of this.shownIds) out[id] = { displayId, title: this.titles.get(id) ?? "" };
    for (const [id, displayId] of this.tombstones) out[id] = { displayId, deleted: true };
    return out;
  }

  /** The caller has already proved these readable. */
  know(id: Id, displayId: string, title: string): void {
    this.recordsSeen.set(id, true);
    this.shownIds.set(id, displayId);
    this.titles.set(id, title);
  }

  async record(id: Id): Promise<boolean> {
    let ok = this.recordsSeen.get(id);
    if (ok === undefined) {
      ok = false;
      if (isUuid(id)) {
        const typeId = await typeOfRecord(this.tx, this.scope.actor.principal.workspaceId, id);
        if (typeId) {
          const defs = await loadTypeDefs(this.tx, typeId);
          const [rec] = await loadRecords(this.tx, defs, [id]);
          ok = !!rec && canReadRecord(this.scope, recordAccessView(defs, rec.row));
          if (ok) { this.shownIds.set(id, rec!.row.displayId); this.titles.set(id, rec!.row.title); }
        } else {
          const t = await tombstoneShown(this.tx, this.scope, id);
          if (t) { this.tombstones.set(id, t); ok = true; }
        }
      }
      this.recordsSeen.set(id, ok);
    }
    return ok;
  }

  /** Undefined when nothing visible is left, else the visible part. */
  async records(v: unknown): Promise<Id | Id[] | undefined> {
    if (v === null || v === undefined) return undefined;
    if (typeof v === "string") return (await this.record(v)) ? v : undefined;
    if (!Array.isArray(v)) return undefined;
    const visible: Id[] = [];
    for (const id of v) if (typeof id === "string" && (await this.record(id))) visible.push(id);
    return visible.length || v.length === 0 ? visible : undefined;
  }

  /** A parent the reader can't read, or a board they hold no grant on, shows as null. */
  async attr(attr: EventAttr, v: unknown): Promise<unknown> {
    if (v === null || v === undefined) return null;
    if (attr === "parent_id") return typeof v === "string" && (await this.record(v)) ? v : null;
    if (attr === "board_id") return typeof v === "string" && this.scope.grants.has(v) ? v : null;
    return v;
  }
}

/**
 * Null unless the reader holds a grant on the board it was deleted from and no record rule narrows what
 * they read there: with one, nobody can say they could have read the record. Null too for an unknown id.
 */
export async function tombstoneShown(tx: Tx, scope: AccessScope, id: Id): Promise<string | null> {
  const t = await one<{ display_id: string; board_id: Id; object_type_id: Id }>(tx, sql`
    SELECT display_id, board_id, object_type_id FROM record_tombstone WHERE record_id = ${id} AND workspace_id = ${scope.actor.principal.workspaceId}`);
  return t && tombstoneVisible(scope, t.board_id, t.object_type_id) ? t.display_id : null;
}

export function tombstoneVisible(scope: AccessScope, boardId: Id, typeId: Id): boolean {
  return scope.grants.has(boardId) && !rulesFor(scope, typeId, boardId, "read").length;
}
