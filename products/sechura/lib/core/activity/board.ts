import { sql, type SQL } from "drizzle-orm";
import type { Actor } from "@/lib/access/actor";
import { loadAccessScope, type AccessScope } from "@/lib/access/boards";
import { recordReadPredicate } from "@/lib/access/predicate";
import { one, rows, toDate, type Tx } from "@/lib/db/tx";
import { isUuid } from "@/lib/ids";
import { ident } from "../ddl/manager";
import { loadTypeDefs } from "../defs";
import { DomainError } from "../errors";
import { describeEvents, tombstoneVisible, Visibility, type ActivityEntry } from "../card/history";
import { PANEL_UNDO_DAYS } from "../undo/undo";
import type { RecordEventKind } from "../records/events";
import { loadRecords } from "../records/rows";
import type { BoardRow, Id, ObjectTypeDef, PrincipalKind } from "../types";

/**
 * The card's own feed (`describeEvents`) over a board's events, so the same rules decide what a reader
 * sees: only records readable NOW, wherever they have moved; no hidden fields, linked records or boards;
 * an event left with nothing to show is dropped. A record deleted for good leaves one `deleted` item, to
 * readers who hold a grant on the board with no record rule narrowing it.
 * A page scans the newest candidates before any access check, so it can come back short: page on
 * `nextBefore`, never on the last item returned.
 */

export const ACTIVITY_KINDS = ["create", "edit", "archive", "comment", "automation"] as const;
export type ActivityKind = (typeof ACTIVITY_KINDS)[number];
export const BOARD_ACTIVITY_DEFAULT_LIMIT = 50;
export const BOARD_ACTIVITY_MAX_LIMIT = 200;
/** Candidates read per page before access is checked: bounds the work a page does on a busy board. */
const SCAN = 500;

const EVENT_KINDS: Record<Exclude<ActivityKind, "automation">, RecordEventKind[]> = {
  create: ["created"],
  edit: ["updated", "stage_changed", "moved_board", "linked", "unlinked", "reparented", "converted", "reordered", "time_logged"],
  archive: ["archived", "restored"],
  comment: ["commented", "comment_changed"],
};

export interface BoardActivityQuery {
  /** Board key or id. */
  board: string;
  /** A principal id: only what they did. */
  person?: Id | null;
  /** A field key: only changes to that field, each entry carrying only its change. */
  field?: string | null;
  kind?: ActivityKind | null;
  /** Dates (YYYY-MM-DD) in the workspace's time zone, both inclusive. */
  from?: string | null;
  to?: string | null;
  before?: number | null;
  limit?: number;
}

export type BoardActivityItem =
  | (ActivityEntry & { type: "event"; recordId: Id; undoEntry?: number; undoBatch?: boolean })
  | { type: "deleted"; eventId: number; at: Date; recordId: Id; displayId: string; principalId: Id; principalName: string; principalKind: PrincipalKind };

export interface RecordRef { displayId: string; title?: string; deleted?: true }

export interface BoardActivityPage {
  items: BoardActivityItem[];
  nextBefore: number | null;
  /** Only records the reader may see; a deleted one says so. */
  records: Record<Id, RecordRef>;
  /** Only boards the reader holds a grant on: id to name. */
  boards: Record<Id, string>;
}

const DAY = /^\d{4}-\d{2}-\d{2}$/;
const validDay = (d: string) => DAY.test(d) && !Number.isNaN(Date.parse(`${d}T00:00:00Z`)) && !d.startsWith("0000") && new Date(d).toISOString().slice(0, 10) === d;

export async function boardActivity(tx: Tx, actor: Actor, q: BoardActivityQuery): Promise<BoardActivityPage> {
  const scope = await loadAccessScope(tx, actor);
  const board = await readableBoard(tx, scope, q.board);
  const defs = await loadTypeDefs(tx, board.objectTypeId);
  const limit = Math.min(Math.max(Math.trunc(q.limit ?? BOARD_ACTIVITY_DEFAULT_LIMIT), 1), BOARD_ACTIVITY_MAX_LIMIT);
  const before = Number.isSafeInteger(q.before) ? q.before! : null;

  let fieldId: Id | null = null;
  if (q.field) {
    const f = defs.fields.find((x) => x.key === q.field);
    // Answered like an unknown field.
    if (!f || scope.rules.hidden.has(f.id)) throw new DomainError("validation", `"${q.field}" isn't a field of ${defs.name}.`, { field: "field" });
    fieldId = f.id;
  }
  if (q.person && !isUuid(q.person)) throw new DomainError("validation", "That isn't a person.", { field: "person" });
  if (q.kind && !(ACTIVITY_KINDS as readonly string[]).includes(q.kind)) throw new DomainError("validation", `Kind is one of ${ACTIVITY_KINDS.join(", ")}.`, { field: "kind" });
  for (const [k, v] of [["from", q.from], ["to", q.to]] as const)
    if (v && !validDay(v)) throw new DomainError("validation", `"${k}" is a date (YYYY-MM-DD).`, { field: k });
  if (q.from && q.to && q.from > q.to) throw new DomainError("validation", "The end date must be on or after the start date.");
  const tz = q.from || q.to ? (await one<{ timezone: string }>(tx, sql`SELECT timezone FROM workspace WHERE id = ${actor.principal.workspaceId}`))?.timezone ?? "UTC" : "UTC";

  const conds = (x: SQL, at: SQL, id: SQL): SQL[] => [
    ...(before !== null ? [sql`${id} < ${before}`] : []),
    ...(q.from ? [sql`${at} >= (${q.from}::date::timestamp AT TIME ZONE ${tz})`] : []),
    ...(q.to ? [sql`${at} < ((${q.to}::date + 1)::timestamp AT TIME ZONE ${tz})`] : []),
    ...(q.person ? [sql`${x} = ${q.person}::uuid`] : []),
  ];
  const evConds = (x: string): SQL => {
    const e = sql.identifier(x);
    return sql.join([
      ...conds(sql`${e}.principal_id`, sql`${e}.created_at`, sql`${e}.id`),
      ...(q.kind === "automation" ? [sql`${e}.cause = 'automation'`]
        : q.kind ? [sql`${e}.kind = ANY(${`{${EVENT_KINDS[q.kind].join(",")}}`}::text[])`] : []),
      ...(fieldId ? [sql`EXISTS (SELECT 1 FROM record_event_field ef WHERE ef.event_id = ${e}.id AND ef.field_id = ${fieldId})`] : []),
      sql`true`,
    ], sql` AND `);
  };
  // Deletions have no field and no automation; they stand under "archive".
  const tombstones = tombstoneVisible(scope, board.id, defs.id) && !fieldId && (!q.kind || q.kind === "archive");
  const cands = await rows<{ id: string; src: "e" | "t" }>(tx, sql`
    SELECT id::text, src FROM (
      (SELECT x.id, 'e' AS src FROM record_event x WHERE x.board_id = ${board.id} AND ${evConds("x")} ORDER BY x.id DESC LIMIT ${SCAN})
      UNION ALL
      (SELECT x.id, 'e' FROM record_event_field mf JOIN record_event x ON x.id = mf.event_id
        WHERE mf.attr = 'board_id' AND (mf.before #>> '{}') = ${board.id}::text AND x.kind = 'moved_board' AND x.board_id <> ${board.id}
          AND ${evConds("x")} ORDER BY mf.event_id DESC LIMIT ${SCAN})
      ${tombstones ? sql`UNION ALL (SELECT t.seq, 't' FROM record_tombstone t WHERE t.board_id = ${board.id}
          AND ${sql.join([...conds(sql`t.deleted_by`, sql`t.deleted_at`, sql`t.seq`), sql`true`], sql` AND `)} ORDER BY t.seq DESC LIMIT ${SCAN})` : sql``}
    ) c ORDER BY c.id DESC LIMIT ${SCAN}`);
  if (!cands.length) return { items: [], nextBefore: null, records: {}, boards: {} };

  const eventIds = cands.filter((c) => c.src === "e").map((c) => c.id);
  const events = eventIds.length ? await rows<Record<string, unknown>>(tx, sql`
    SELECT e.*, p.name AS principal_name FROM record_event e JOIN principal p ON p.id = e.principal_id
    JOIN ${ident(defs.tableName)} r ON r.id = e.record_id
    WHERE e.id = ANY(${`{${eventIds.join(",")}}`}::bigint[]) AND ${recordReadPredicate(scope, defs, "r")}
    ORDER BY e.id DESC LIMIT ${limit}`) : [];
  const graves = tombstones ? await rows<{ seq: string; record_id: Id; display_id: string; deleted_by: Id; deleted_at: Date; name: string; kind: PrincipalKind }>(tx, sql`
    SELECT t.seq::text, t.record_id, t.display_id, t.deleted_by, t.deleted_at, p.name, p.kind FROM record_tombstone t JOIN principal p ON p.id = t.deleted_by
    WHERE t.board_id = ${board.id} AND t.seq = ANY(${`{${cands.filter((c) => c.src === "t").map((c) => c.id).join(",")}}`}::bigint[])`) : [];

  // The newest `limit` of both, by the one sequence they share.
  const order = [...events.map((e) => ({ id: Number(e.id), e })), ...graves.map((g) => ({ id: Number(g.seq), g }))]
    .sort((a, b) => b.id - a.id).slice(0, limit);
  const nextBefore = order.length === limit ? order.at(-1)!.id : cands.length === SCAN ? Number(cands.at(-1)!.id) : null;
  const pageEvents = order.flatMap((o) => ("e" in o ? [o.e] : []));

  const seen = new Visibility(tx, scope);
  const recs = await loadRecords(tx, defs, [...new Set(pageEvents.map((e) => e.record_id as Id))]);
  for (const r of recs) seen.know(r.row.id, r.row.displayId, r.row.title);
  const entries = new Map((await describeEvents(tx, scope, defs, pageEvents, fieldId, seen)).map((x) => [x.eventId, x]));
  const undo = await undoEntries(tx, actor, pageEvents.filter((e) => e.principal_id === actor.principal.id).map((e) => Number(e.id)));
  const recordOf = new Map(pageEvents.map((e) => [Number(e.id), e.record_id as Id]));

  const items: BoardActivityItem[] = [];
  for (const o of order) {
    if ("g" in o) {
      const g = o.g;
      items.push({ type: "deleted", eventId: o.id, at: toDate(g.deleted_at)!, recordId: g.record_id, displayId: g.display_id, principalId: g.deleted_by, principalName: g.name, principalKind: g.kind });
      continue;
    }
    const entry = entries.get(o.id);
    if (!entry) continue;
    const u = undo.get(o.id);
    items.push({ ...entry, type: "event", recordId: recordOf.get(o.id)!, ...u });
  }
  // Only titles attached to a visible entry: the whole map would reveal the record behind a fully masked edit.
  const refs = seen.refs();
  const records: Record<Id, RecordRef> = {};
  for (const item of items) {
    if (item.type === "deleted") {
      records[item.recordId] = { displayId: item.displayId, deleted: true };
      continue;
    }
    const ids = [item.recordId, item.duplicatedFrom?.id, ...item.changes.flatMap((c) => [c.before, c.after].flat())];
    for (const id of ids) if (typeof id === "string" && Object.hasOwn(refs, id)) records[id] = refs[id]!;
  }
  const boards: Record<Id, string> = {};
  for (const it of items) {
    if (it.type !== "event") continue;
    for (const c of it.changes) {
      if (!("attr" in c) || c.attr !== "board_id") continue;
      for (const v of [c.before, c.after]) if (typeof v === "string" && scope.grants.has(v)) boards[v] = scope.boards.get(v)?.name ?? "";
    }
  }
  return { items, nextBefore, records, boards };
}

/**
 * One the reader holds a grant on, or where they can read at least one record. Anything else, and an
 * archived board, is the same not-found as an unknown key.
 */
async function readableBoard(tx: Tx, scope: AccessScope, ref: string): Promise<BoardRow> {
  const nope = () => new DomainError("not_found", "That board doesn't exist or you can't see it.");
  const board = [...scope.boards.values()].find((b) => b.key === ref || b.id === ref);
  if (!board || board.archivedAt) throw nope();
  if (scope.grants.has(board.id)) return board;
  const defs: ObjectTypeDef = await loadTypeDefs(tx, board.objectTypeId);
  const any = await one(tx, sql`SELECT 1 FROM ${ident(defs.tableName)} r WHERE r.board_id = ${board.id} AND ${recordReadPredicate(scope, defs, "r")} LIMIT 1`);
  if (!any) throw nope();
  return board;
}

/** Only entries still on their stack and made within the window: event id to entry id. */
async function undoEntries(tx: Tx, actor: Actor, eventIds: number[]) {
  const out = new Map<number, { undoEntry: number; undoBatch: boolean }>();
  if (!eventIds.length || actor.channel !== "ui") return out;
  for (const r of await rows<{ id: string; e: string; batch: boolean }>(tx, sql`
    SELECT u.id::text, (x->>'e') AS e, jsonb_array_length(u.events) > 1 AS batch
    FROM undo_entry u, jsonb_array_elements(u.events) x
    WHERE u.principal_id = ${actor.principal.id} AND u.state = 'done' AND u.created_at > now() - make_interval(days => ${PANEL_UNDO_DAYS})
      AND (x->>'e')::bigint = ANY(${`{${eventIds.join(",")}}`}::bigint[])`))
    out.set(Number(r.e), { undoEntry: Number(r.id), undoBatch: r.batch });
  return out;
}
