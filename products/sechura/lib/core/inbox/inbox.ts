import { sql, type SQL } from "drizzle-orm";
import type { Actor } from "@/lib/access/actor";
import { loadAccessScope, type AccessScope } from "@/lib/access/boards";
import { rows, toDate, type Tx } from "@/lib/db/tx";
import { isUuid } from "@/lib/ids";
import { ident } from "../ddl/manager";
import { FIELD_NOTICES, type NotificationKind } from "../card/notify";
import type { Id, ObjectTypeDef } from "../types";
import { reachableTypes, readableRecordSql } from "./readable";

/**
 * unread: read_at IS NULL, archived_at IS NULL
 * read: read_at set, archived_at IS NULL
 * archived: archived_at set (archiving also marks it read)
 * EVERY read, count and state change ANDs the record's CURRENT readability in SQL, so an item about a
 * record the recipient can no longer read vanishes and a hidden item can't be probed by id. Items quote
 * only the record's display id and title, never field values.
 */
export type InboxState = "unread" | "all" | "archived";

export interface InboxItem {
  /** `recordId` null and `displayId` empty: it is about a board (kind `shared`), whose name is the title. */
  id: Id; kind: NotificationKind; recordId: Id | null; href: string; displayId: string; title: string;
  boardName: string | null; actorName: string; commentId: Id | null;
  actorIsAgent: boolean;
  /** An automation's notice text (kind `automation`), else null. */
  message: string | null;
  /**
   * `closed`: the record was closed by then. Only ever the recipient's own. An `automation` due-date alert a
   * reminder at the same time merged into carries one too.
   */
  reminder: { note: string | null; at: Date; closed: boolean } | null;
  readAt: Date | null; archivedAt: Date | null; createdAt: Date;
}
export interface InboxPage { items: InboxItem[]; nextBefore: Id | null }

interface Ctx { scope: AccessScope; types: ObjectTypeDef[]; readable: SQL }

async function inboxContext(tx: Tx, actor: Actor): Promise<Ctx> {
  const scope = await loadAccessScope(tx, actor);
  const types = await reachableTypes(tx, scope);
  return { scope, types, readable: sql`(CASE WHEN n.board_id IS NOT NULL THEN n.board_id = ANY(${`{${[...scope.grants.keys()].join(",")}}`}::uuid[])
    ELSE ${readableRecordSql(scope, types, sql`n.record_id`)} AND ${fieldNoticesShown(scope)} END)` };
}

/**
 * Shown (and counted) only while the reader can see a field of that kind its event changed, the same rule
 * as delivery (card/notify.ts).
 */
function fieldNoticesShown(scope: AccessScope): SQL {
  if (!scope.rules.hidden.size) return sql`true`;
  const hidden = sql`ARRAY[${sql.join([...scope.rules.hidden.keys()].map((f) => sql`${f}`), sql`, `)}]::uuid[]`;
  const branches = Object.entries(FIELD_NOTICES).map(([kind, types]) => sql`(n.kind = ${kind} AND NOT EXISTS (
    SELECT 1 FROM record_event_field ef JOIN field fd ON fd.id = ef.field_id
    WHERE ef.event_id = n.event_id AND fd.type = ANY(ARRAY[${sql.join(types!.map((t) => sql`${t}`), sql`, `)}]::text[]) AND NOT (ef.field_id = ANY(${hidden}))))`);
  return sql`NOT (${sql.join(branches, sql` OR `)})`;
}

const stateSql = (state: InboxState): SQL =>
  state === "unread" ? sql`n.read_at IS NULL AND n.archived_at IS NULL`
  : state === "archived" ? sql`n.archived_at IS NOT NULL`
  : sql`n.archived_at IS NULL`;

/**
 * Its anchoring event, unless it carries `sort_key` (a reminder sits where an event as it fired would
 * have). Rows written before 0087 have none.
 */
const placeSql = (alias: string) => sql`COALESCE(${sql.identifier(alias)}.sort_key, ${sql.identifier(alias)}.event_id)`;

/** `where` may name the notice (`n`) and the event it is about (`e`). */
export async function listInbox(
  tx: Tx, actor: Actor, opts: { state?: InboxState; limit?: number; before?: Id; /** When `before` was written: it may be a notice of another app, which has no place here. */ beforeAt?: string; where?: SQL; digest?: { since: Date; until: Date; kinds: string[] } } = {},
): Promise<InboxPage> {
  const c = await inboxContext(tx, actor);
  const limit = Math.min(Math.max(opts.limit ?? 50, 1), 200);
  const from = sql`SELECT ${placeSql("b")}, b.id FROM notification b WHERE b.id = ${isUuid(opts.before) ? opts.before : null}::uuid AND b.recipient_id = ${actor.principal.id}`;
  // Read down the list only until the page is full: checking every notice a person was ever sent cost more
  // with every one of them.
  const raw = await rows<Record<string, unknown>>(tx, sql`
    SELECT n.id, n.kind, n.record_id, n.board_id, n.comment_id, n.read_at, n.archived_at, n.created_at, n.message,
           p.name AS actor_name, p.kind AS actor_kind, ri.object_type_id,
           rm.id AS reminder_id, rm.note AS reminder_note, rm.remind_at AS reminder_at, rm.closed AS reminder_closed
    FROM (SELECT n.* FROM (SELECT n.*, ${placeSql("n")} AS place FROM notification n ${opts.where ? sql`LEFT JOIN record_event e ON e.id = n.event_id` : sql``}
      WHERE n.recipient_id = ${actor.principal.id} AND ${stateSql(opts.state ?? "all")}
      ${opts.digest ? sql`AND n.created_at > ${opts.digest.since.toISOString()}::timestamptz AND n.created_at <= ${opts.digest.until.toISOString()}::timestamptz
        AND n.kind = ANY(${`{${opts.digest.kinds.join(",")}}`}::text[])` : sql``}
      ${opts.before ? sql`AND CASE WHEN EXISTS (${from}) THEN (${placeSql("n")}, n.id) < (${from}) ELSE ${opts.beforeAt ? sql`n.created_at < ${opts.beforeAt}::timestamptz` : sql`false`} END` : sql``}
      ${opts.where ? sql`AND (${opts.where})` : sql``}
      ORDER BY place DESC, n.id DESC OFFSET 0) n WHERE ${c.readable}
      ORDER BY n.place DESC, n.id DESC LIMIT ${limit + 1}) n
    LEFT JOIN record_event e ON e.id = n.event_id
    JOIN principal p ON p.id = COALESCE(n.actor_id, e.principal_id)
    LEFT JOIN record_index ri ON ri.id = n.record_id
    LEFT JOIN reminder rm ON rm.id = n.reminder_id AND rm.owner_id = n.recipient_id
    ORDER BY n.place DESC, n.id DESC`);
  const page = raw.slice(0, limit);
  const labels = await recordLabels(tx, c, page.filter((r) => r.record_id).map((r) => ({ id: r.record_id as Id, typeId: r.object_type_id as Id })));
  const items: InboxItem[] = [];
  for (const n of page) {
    const b = n.board_id ? c.scope.boards.get(n.board_id as Id) : undefined;
    const l = b ? { displayId: "", title: b.name, boardName: b.name } : labels.get(n.record_id as Id);
    if (!l) continue; // Unreachable: the same snapshot's predicate admitted it
    items.push({
      id: n.id as Id, kind: n.kind as NotificationKind, recordId: n.record_id as Id | null, href: b ? `/b/${b.key}` : `/records/${n.record_id}`,
      displayId: l.displayId, title: l.title, boardName: l.boardName,
      actorName: n.actor_name as string, actorIsAgent: n.actor_kind === "agent", commentId: (n.comment_id as Id | null) ?? null, message: (n.message as string | null) ?? null,
      reminder: n.reminder_id ? { note: (n.reminder_note as string | null) ?? null, at: toDate(n.reminder_at)!, closed: n.reminder_closed === true } : null,
      readAt: toDate(n.read_at), archivedAt: toDate(n.archived_at), createdAt: toDate(n.created_at)!,
    });
  }
  return { items, nextBefore: raw.length > limit ? (page[page.length - 1]!.id as Id) : null };
}

export async function unreadCount(tx: Tx, actor: Actor): Promise<number> {
  const c = await inboxContext(tx, actor);
  const [r] = await rows<{ n: number }>(tx, sql`
    SELECT count(*)::int AS n FROM notification n
    WHERE n.recipient_id = ${actor.principal.id} AND n.read_at IS NULL AND n.archived_at IS NULL AND ${c.readable}`);
  return r?.n ?? 0;
}

export type InboxAction = "read" | "unread" | "archive" | "unarchive";

const SETS: Record<InboxAction, { set: SQL; where: SQL }> = {
  read: { set: sql`read_at = now()`, where: sql`n.read_at IS NULL` },
  unread: { set: sql`read_at = NULL, archived_at = NULL`, where: sql`(n.read_at IS NOT NULL OR n.archived_at IS NOT NULL)` },
  archive: { set: sql`archived_at = now(), read_at = COALESCE(n.read_at, now())`, where: sql`n.archived_at IS NULL` },
  unarchive: { set: sql`archived_at = NULL`, where: sql`n.archived_at IS NOT NULL` },
};

/**
 * The actor's OWN only. `ids` omitted means every item currently in `scope`. Items about records the actor
 * can't read are untouched and uncounted. Returns how many changed. Run inside `withCommandTx`.
 */
export async function setInboxState(
  tx: Tx, actor: Actor, action: InboxAction, target: { ids: Id[] } | { state: InboxState } | { recordId: Id } | { boardId: Id },
): Promise<number> {
  const c = await inboxContext(tx, actor);
  const which = "ids" in target
    ? sql`n.id = ANY(${`{${target.ids.filter(isUuid).join(",")}}`}::uuid[])`
    : "recordId" in target ? sql`n.record_id = ${target.recordId}`
    : "boardId" in target ? sql`n.board_id = ${target.boardId}`
    : stateSql(target.state);
  const r = await rows(tx, sql`
    UPDATE notification n SET ${SETS[action].set}
    WHERE n.recipient_id = ${actor.principal.id} AND ${which} AND ${SETS[action].where} AND ${c.readable}
    RETURNING n.id`);
  return r.length;
}

interface Label { displayId: string; title: string; boardName: string | null }

/** Board name only if the actor holds that board. One query per type. */
async function recordLabels(tx: Tx, c: Ctx, recs: Array<{ id: Id; typeId: Id }>): Promise<Map<Id, Label>> {
  const out = new Map<Id, Label>();
  const byType = new Map<Id, Id[]>();
  for (const r of recs) byType.set(r.typeId, [...(byType.get(r.typeId) ?? []), r.id]);
  for (const [typeId, ids] of byType) {
    const d = c.types.find((t) => t.id === typeId);
    if (!d) continue;
    const found = await rows<{ id: Id; title: string; number: string; board_id: Id }>(tx, sql`
      SELECT id, title, number::text AS number, board_id FROM ${ident(d.tableName)}
      WHERE id = ANY(ARRAY[${sql.join(ids.map((i) => sql`${i}`), sql`, `)}]::uuid[])`);
    for (const f of found) {
      const b = c.scope.grants.has(f.board_id) ? c.scope.boards.get(f.board_id) : undefined;
      out.set(f.id, { displayId: `${d.numberPrefix}-${f.number}`, title: f.title, boardName: b?.name ?? null });
    }
  }
  return out;
}
