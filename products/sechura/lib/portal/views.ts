import { sql, type SQL } from "drizzle-orm";
import type { Id } from "@/lib/core/types";
import type { ClientAction, PortalActor, PortalTx } from "./contract";
// From ./read, never the contract: its lazy imports reach the write side.
import { portalRead as withPortalRead } from "./read";
import { displayNumber, isLinkType, stageOf, type FieldDisplay, type PortalFieldMeta, type PortalFile } from "./format";
import { boardOpenToSql } from "./board-scope";
import { DEFAULT_WORDS, resolveLayout, type PortalWords, type ProjectedLayout } from "./layout";

/**
 * Read ONLY through withPortalRead as wl_portal: import no core read and no wl_app pool, so a bug here can
 * only show less than the projection holds, never more. Every statement costs a second round trip
 * (lib/portal/read.ts). A record that isn't in the account's copy, on a board that is updating, or a
 * random id all come back as null: the page answers 404.
 */

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const isPortalId = (s: unknown): s is Id => typeof s === "string" && UUID.test(s);

async function q<T>(tx: PortalTx, s: SQL): Promise<T[]> {
  return [...((await tx.execute(s)) as unknown as T[])];
}

export interface RequestFormMeta {
  heading: string; intro: string; titleLabel: string; submitLabel: string; thanks: string;
  fields: Id[]; required: Id[];
}

export interface BoardMeta {
  id: Id; name: string; reference: boolean; actions: ClientAction[]; updating: boolean;
  fields: PortalFieldMeta[]; requestForm: RequestFormMeta | null;
  /** lib/portal/layout.ts resolveLayout; null: the defaults. */
  layout: ProjectedLayout | null;
}

export interface StageCount { id: string; label: string; colour: string; category: string; n: number }
export interface BoardSummary {
  id: Id; name: string; actions: ClientAction[]; updating: boolean; records: number; awaiting: number; canRequest: boolean;
  /** In stage order, over the board's main status field; empty without one. */
  mix: StageCount[];
  words: PortalWords;
}

export interface RowItem { id: Id; boardId: Id; displayId: string; title: string; values: Record<Id, unknown>; following: boolean }

export interface ApprovalItem {
  approvalId: Id; recordId: Id; boardId: Id; boardName: string; displayId: string; title: string;
  generation: number; state: string; awaiting: boolean; decision: "approve" | "reject" | null; decidedAt: string | null;
  requestedAt: string; dueAt: string; resolvedAt: string | null; canAct: boolean;
}

export interface CommentItem {
  id: Id; parentId: Id | null; authorName: string; authorIsClient: boolean; body: string;
  createdAt: string; editedAt: string | null; deleted: boolean; files: PortalFile[];
  /** Told about it and hasn't opened the record since. */
  unread: boolean;
}

export interface HistoryItem { id: string; fieldId: Id | null; attr: string | null; at: string; before: unknown; after: unknown }

export interface LinkGroup {
  field: PortalFieldMeta;
  items: Array<{ id: Id; displayId: string; title: string; boardId: Id; reference: boolean; values: Record<Id, unknown> }>;
}

export interface RecordPage {
  unreadStatus: boolean;
  record: RowItem & { reference: boolean };
  board: BoardMeta;
  /** In field order; link fields are in `links`. */
  fields: PortalFieldMeta[];
  links: LinkGroup[];
  /** A catalogue row's own exposed fields. */
  boards: Record<Id, BoardMeta>;
  comments: CommentItem[];
  history: HistoryItem[];
  approvals: ApprovalItem[];
}

export interface ActivityItem {
  kind: "change" | "comment"; key: string; recordId: Id; boardId: Id; displayId: string; title: string; at: string;
  fieldId?: Id | null; attr?: string | null; before?: unknown; after?: unknown;
  authorName?: string; authorIsClient?: boolean; body?: string;
}

const BOARD_META = sql`
  SELECT pb.board_id AS id, pb.name, pb.reference, pb.client_actions AS actions, pb.request_form AS "requestForm", pb.layout,
         (g.live IS NULL) AS updating,
         COALESCE((SELECT jsonb_agg(jsonb_build_object('id', pf.field_id, 'key', pf.key, 'name', pf.name, 'type', pf.type,
                   'display', pf.display, 'position', pf.position) ORDER BY pf.position, pf.field_id)
                   FROM portal_field pf WHERE pf.board_id = pb.board_id), '[]'::jsonb) AS fields
  FROM portal_board pb LEFT JOIN portal_generation g ON g.board_id = pb.board_id`;

type BoardRow = Omit<BoardMeta, "fields"> & { fields: Array<Omit<PortalFieldMeta, "display"> & { display: FieldDisplay | null }> };
const boardOf = (b: BoardRow): BoardMeta => ({
  ...b, actions: (b.actions ?? []) as ClientAction[], updating: !!b.updating,
  fields: (b.fields ?? []).map((f) => ({ ...f, display: f.display ?? {} })),
  requestForm: b.requestForm && (b.actions ?? []).includes("request") ? b.requestForm : null,
  layout: b.layout ?? null,
});

/** Never another client's (0097's policies say so too). */
async function boardsById(tx: PortalTx, actor: PortalActor, ids: Id[]): Promise<Record<Id, BoardMeta>> {
  const list = [...new Set(ids)].filter(isPortalId);
  if (!list.length) return {};
  const r = await q<BoardRow>(tx, sql`${BOARD_META} WHERE pb.board_id = ANY(${`{${list.join(",")}}`}::uuid[]) AND ${boardOpenToSql("pb", actor.clientAccountId)}`);
  return Object.fromEntries(r.map((b) => [b.id, boardOf(b)]));
}

// Even when the Updates window contains only newer read ones.
const unreadCount = (actor: PortalActor) => sql`((SELECT count(*) FROM portal_comment c WHERE ${actor.principalId}::uuid = ANY(c.unread) AND c.deleted_at IS NULL)
              + (SELECT count(DISTINCT (e.record_id, e.event_id)) FROM portal_event_field e WHERE ${actor.principalId}::uuid = ANY(e.unread)))::int`;

/**
 * Only those holding records of their account, or taking their requests: another client's board is never
 * named to them.
 */
export async function portalShell(actor: PortalActor): Promise<{ boards: BoardSummary[]; awaiting: number; unread: number }> {
  return withPortalRead(actor, async (tx) => {
    const r = await q<{ id: Id; name: string; actions: string[]; updating: boolean; records: number; awaiting: number; has_form: boolean;
      status: { display: FieldDisplay } | null; mix: Array<{ stage: string | null; n: number }>; unread: number; words: Partial<PortalWords> | null }>(tx, sql`
      SELECT pb.board_id AS id, pb.name, pb.client_actions AS actions, (g.live IS NULL) AS updating, (pb.request_form IS NOT NULL) AS has_form,
             pb.layout -> 'words' AS words,
             -- Lane PS (O-133): the messages this contact was told about and hasn't read (the same on every row),
             -- and (O-138) the status changes, one per event however many status fields it moved.
             ${unreadCount(actor)} AS unread,
             (SELECT count(*) FROM portal_record pr WHERE pr.board_id = pb.board_id AND NOT pr.reference)::int AS records,
             (SELECT count(*) FROM portal_approval pa JOIN portal_record pr ON pr.record_id = pa.record_id AND pr.generation = pa.generation
              WHERE pa.board_id = pb.board_id AND pa.principal_id = ${actor.principalId} AND pa.awaiting)::int AS awaiting,
             st.status,
             COALESCE((SELECT jsonb_agg(jsonb_build_object('stage', m.stage, 'n', m.n)) FROM (
               SELECT pr."values" ->> st.field_id AS stage, count(*)::int AS n FROM portal_record pr
               WHERE pr.board_id = pb.board_id AND NOT pr.reference AND st.field_id IS NOT NULL GROUP BY 1) m), '[]'::jsonb) AS mix
      FROM portal_board pb LEFT JOIN portal_generation g ON g.board_id = pb.board_id
      LEFT JOIN LATERAL (SELECT pf.field_id::text AS field_id, jsonb_build_object('display', pf.display) AS status FROM portal_field pf
                         WHERE pf.board_id = pb.board_id AND pf.type = 'status'
                         -- Lane CFG-PORTAL: the layout's main status, else the first one (resolveLayout's rule).
                         ORDER BY COALESCE(pf.field_id::text = pb.layout ->> 'status', false) DESC, pf.position, pf.field_id LIMIT 1) st ON true
      WHERE NOT pb.reference AND ${boardOpenToSql("pb", actor.clientAccountId)} ORDER BY pb.name, pb.board_id`);
    const boards = r.map((b) => {
      const stages = (b.status?.display?.stages ?? []).filter((s) => !s.archived);
      const counts = new Map((b.mix ?? []).map((m) => [m.stage, Number(m.n)]));
      const mix = stages.map((s) => ({ id: s.id, label: s.label, colour: s.colour, category: s.category, n: (counts.get(s.id) ?? 0) + (counts.get(s.key) ?? 0) }));
      return {
        id: b.id, name: b.name, actions: (b.actions ?? []) as ClientAction[], updating: !!b.updating, records: Number(b.records),
        awaiting: Number(b.awaiting), canRequest: !!b.has_form && (b.actions ?? []).includes("request"), mix,
        words: { ...DEFAULT_WORDS, ...Object.fromEntries(Object.entries(b.words ?? {}).filter(([, v]) => typeof v === "string" && v.trim())) },
      };
    }).filter((b) => b.records > 0 || b.canRequest);
    return { boards, awaiting: boards.reduce((n, b) => n + b.awaiting, 0), unread: Number(r[0]?.unread ?? 0) };
  });
}

const APPROVAL_COLS = sql`
  pa.approval_id AS "approvalId", pa.record_id AS "recordId", pa.board_id AS "boardId", pb.name AS "boardName",
  pr.display_id AS "displayId", pr.title, pa.approval_generation AS generation, pa.state, pa.awaiting, pa.decision,
  pa.decided_at AS "decidedAt", pa.requested_at AS "requestedAt", pa.due_at AS "dueAt", pa.resolved_at AS "resolvedAt",
  ('approve' = ANY(pb.client_actions)) AS "canAct"`;
const APPROVAL_FROM = sql`
  FROM portal_approval pa
  JOIN portal_record pr ON pr.record_id = pa.record_id AND pr.generation = pa.generation
  JOIN portal_board pb ON pb.board_id = pa.board_id`;

export async function portalHome(actor: PortalActor): Promise<{ activity: ActivityItem[]; boards: Record<Id, BoardMeta> }> {
  return withPortalRead(actor, async (tx) => {
    const [r] = await q<{ history: Array<Record<string, unknown>>; comments: Array<Record<string, unknown>> }>(tx, sql`
      SELECT
        COALESCE((SELECT jsonb_agg(to_jsonb(h) ORDER BY h.at DESC, h.event_field_id DESC) FROM (
          SELECT e.record_id, e.board_id, e.event_field_id::text, e.field_id, e.attr, e.at, e.before, e.after, pr.display_id, pr.title
          FROM portal_event_field e JOIN portal_record pr ON pr.record_id = e.record_id AND pr.generation = e.generation
          ORDER BY e.at DESC, e.event_field_id DESC LIMIT 16) h), '[]'::jsonb) AS history,
        COALESCE((SELECT jsonb_agg(to_jsonb(c) ORDER BY c.created_at DESC) FROM (
          SELECT c.comment_id, c.record_id, c.board_id, c.author_name, c.author_is_client, left(c.body, 280) AS body, c.created_at,
                 pr.display_id, pr.title
          FROM portal_comment c JOIN portal_record pr ON pr.record_id = c.record_id AND pr.generation = c.generation
          WHERE c.deleted_at IS NULL ORDER BY c.created_at DESC LIMIT 8) c), '[]'::jsonb) AS comments`);
    const activity: ActivityItem[] = [
      ...r!.history.map((h) => ({
        kind: "change" as const, key: `e${h.event_field_id}`, recordId: h.record_id as Id, boardId: h.board_id as Id,
        displayId: h.display_id as string, title: h.title as string, at: h.at as string,
        fieldId: (h.field_id as Id | null) ?? null, attr: (h.attr as string | null) ?? null, before: h.before, after: h.after,
      })),
      ...r!.comments.map((c) => ({
        kind: "comment" as const, key: `c${c.comment_id}`, recordId: c.record_id as Id, boardId: c.board_id as Id,
        displayId: c.display_id as string, title: c.title as string, at: c.created_at as string,
        authorName: c.author_name as string, authorIsClient: c.author_is_client as boolean, body: c.body as string,
      })),
    ].sort((a, b) => (a.at < b.at ? 1 : a.at > b.at ? -1 : 0)).slice(0, 16);
    const boards = await boardsById(tx, actor, activity.map((a) => a.boardId));
    return { activity, boards };
  });
}

export type UpdateItem = {
  kind: "message"; key: string; commentId: Id; recordId: Id; boardId: Id; displayId: string; title: string;
  authorName: string; body: string; at: string; reply: boolean; unread: boolean;
} | {
  /** One per event, each moved status field a change. */
  kind: "status"; key: string; eventId: string; recordId: Id; boardId: Id; displayId: string; title: string; at: string;
  changes: Array<{ fieldId: Id; before: unknown; after: unknown }>; unread: boolean;
};

export const UPDATES_LIMIT = 100;

/**
 * Newest first, as the account's own copy holds it: a message or a change on a record the account no
 * longer sees, or a field no longer exposed, isn't here.
 */
export async function portalUpdates(actor: PortalActor): Promise<{ items: UpdateItem[]; unread: number; boards: Record<Id, BoardMeta> }> {
  return withPortalRead(actor, async (tx) => {
    const r = await q<{ comment_id: Id; record_id: Id; board_id: Id; display_id: string; title: string; author_name: string; body: string;
      created_at: string; parent_id: Id | null; unread: boolean }>(tx, sql`
      SELECT c.comment_id, c.record_id, c.board_id, pr.display_id, pr.title, c.author_name, left(c.body, 600) AS body, c.created_at,
             c.parent_id, (${actor.principalId}::uuid = ANY(c.unread)) AS unread
      FROM portal_comment c JOIN portal_record pr ON pr.record_id = c.record_id AND pr.generation = c.generation
      WHERE ${actor.principalId}::uuid = ANY(c.told) AND c.deleted_at IS NULL
      ORDER BY c.created_at DESC, c.comment_id LIMIT ${UPDATES_LIMIT}`);
    const st = await q<{ record_id: Id; event_id: string; board_id: Id; display_id: string; title: string; at: string; unread: boolean;
      changes: Array<{ fieldId: Id; before: unknown; after: unknown }> }>(tx, sql`
      SELECT e.record_id, e.event_id::text, e.board_id, pr.display_id, pr.title, min(e.at) AS at,
             bool_or(${actor.principalId}::uuid = ANY(e.unread)) AS unread,
             jsonb_agg(jsonb_build_object('fieldId', e.field_id, 'before', e.before, 'after', e.after) ORDER BY e.event_field_id) AS changes
      FROM portal_event_field e JOIN portal_record pr ON pr.record_id = e.record_id AND pr.generation = e.generation
      WHERE ${actor.principalId}::uuid = ANY(e.told)
      GROUP BY e.record_id, e.event_id, e.board_id, pr.display_id, pr.title
      ORDER BY min(e.at) DESC, e.event_id DESC LIMIT ${UPDATES_LIMIT}`);
    const items: UpdateItem[] = [
      ...r.map((c) => ({
        kind: "message" as const, key: `c${c.comment_id}`, commentId: c.comment_id, recordId: c.record_id, boardId: c.board_id, displayId: c.display_id,
        title: c.title, authorName: c.author_name, body: c.body, at: c.created_at, reply: !!c.parent_id, unread: !!c.unread,
      })),
      ...st.map((e) => ({
        kind: "status" as const, key: `e${e.event_id}`, eventId: e.event_id, recordId: e.record_id, boardId: e.board_id, displayId: e.display_id,
        title: e.title, at: e.at, changes: e.changes ?? [], unread: !!e.unread,
      })),
    ].sort((a, b) => (a.at < b.at ? 1 : a.at > b.at ? -1 : 0)).slice(0, UPDATES_LIMIT);
    const boards = await boardsById(tx, actor, items.filter((i) => i.kind === "status").map((i) => i.boardId));
    const [total] = await q<{ unread: number }>(tx, sql`SELECT ${unreadCount(actor)} AS unread`);
    return { items, unread: Number(total!.unread), boards };
  });
}

export const BOARD_PAGE_LIMIT = 500;

/**
 * Newest first, optionally narrowed by a title search or one stage. Null when the board isn't shown to the
 * account, or is a catalogue (reached only through a link).
 */
export async function portalBoardPage(actor: PortalActor, boardId: Id, opts: { q?: string; stage?: string } = {}): Promise<{ board: BoardMeta; rows: RowItem[]; total: number } | null> {
  if (!isPortalId(boardId)) return null;
  return withPortalRead(actor, async (tx) => {
    const boards = await boardsById(tx, actor, [boardId]);
    const board = boards[boardId];
    if (!board || board.reference) return null;
    const status = resolveLayout(board.fields, board.layout).status;
    const stage = opts.stage && status ? stageOf(status, opts.stage) : null;
    const text = (opts.q ?? "").trim().slice(0, 100);
    const r = await q<{ id: Id; display_id: string; title: string; values: Record<Id, unknown>; followers: Id[]; total: number }>(tx, sql`
      SELECT pr.record_id AS id, pr.display_id, pr.title, pr."values", pr.followers, count(*) OVER ()::int AS total
      FROM portal_record pr
      WHERE pr.board_id = ${boardId} AND NOT pr.reference
        ${text ? sql`AND (pr.title ILIKE ${`%${text.replace(/[\\%_]/g, (c) => `\\${c}`)}%`} OR pr.display_id ILIKE ${`%${text.replace(/[\\%_]/g, (c) => `\\${c}`)}%`})` : sql``}
        ${stage && status ? sql`AND pr."values" ->> ${status.id} = ${stage.id}` : sql``}
      ORDER BY substring(pr.display_id from '[0-9]+$')::bigint DESC NULLS LAST, pr.record_id
      LIMIT ${BOARD_PAGE_LIMIT}`);
    const rows = r.map((x) => ({
      id: x.id, boardId, displayId: x.display_id, title: x.title, values: x.values ?? {}, following: (x.followers ?? []).includes(actor.principalId),
    }));
    // No page of theirs: its name isn't shown, by link or by URL.
    if (!rows.length && !board.requestForm && !board.updating) {
      const [any] = await q<{ n: boolean }>(tx, sql`SELECT EXISTS (SELECT 1 FROM portal_record WHERE board_id = ${boardId} AND NOT reference) AS n`);
      if (!any?.n) return null;
    }
    return { board, rows, total: r[0]?.total ?? 0 };
  });
}

/** Or a catalogue row it reaches; null otherwise. */
export async function portalRecordPage(actor: PortalActor, recordId: Id): Promise<RecordPage | null> {
  if (!isPortalId(recordId)) return null;
  return withPortalRead(actor, async (tx) => {
    const [r] = await q<{
      unread_status: boolean;
      rec: { record_id: Id; board_id: Id; display_id: string; title: string; values: Record<Id, unknown>; reference: boolean; followers: Id[] } | null;
      links: Array<{ field_id: Id; position: number; target_id: Id; display_id: string; title: string; board_id: Id; values: Record<Id, unknown>; reference: boolean }>;
      comments: Array<{ comment_id: Id; parent_id: Id | null; author_name: string; author_is_client: boolean; body: string; created_at: string; edited_at: string | null; deleted_at: string | null; files: PortalFile[]; unread: boolean }>;
      history: Array<{ event_field_id: string; field_id: Id | null; attr: string | null; at: string; before: unknown; after: unknown }>;
      approvals: ApprovalItem[];
    }>(tx, sql`
      SELECT
        EXISTS (SELECT 1 FROM portal_event_field WHERE record_id = ${recordId} AND ${actor.principalId}::uuid = ANY(unread)) AS unread_status,
        (SELECT to_jsonb(x) FROM (SELECT record_id, board_id, display_id, title, "values", reference, followers
                                  FROM portal_record WHERE record_id = ${recordId}) x) AS rec,
        COALESCE((SELECT jsonb_agg(to_jsonb(l) ORDER BY l.field_id, l.position) FROM (
          SELECT pl.field_id, pl.position, t.record_id AS target_id, t.display_id, t.title, t.board_id, t."values", t.reference
          FROM portal_link pl JOIN portal_record t ON t.record_id = pl.target_id WHERE pl.record_id = ${recordId}) l), '[]'::jsonb) AS links,
        COALESCE((SELECT jsonb_agg(to_jsonb(c) ORDER BY c.created_at, c.comment_id) FROM (
          SELECT comment_id, parent_id, author_name, author_is_client, body, created_at, edited_at, deleted_at, files,
                 (${actor.principalId}::uuid = ANY(unread)) AS unread
          FROM portal_comment WHERE record_id = ${recordId}) c), '[]'::jsonb) AS comments,
        COALESCE((SELECT jsonb_agg(to_jsonb(e) ORDER BY e.event_id DESC, e.event_field_id DESC) FROM (
          SELECT event_field_id::text, event_id, field_id, attr, at, before, after
          FROM portal_event_field WHERE record_id = ${recordId} ORDER BY event_id DESC, event_field_id DESC LIMIT 200) e), '[]'::jsonb) AS history,
        COALESCE((SELECT jsonb_agg(to_jsonb(a) ORDER BY a."requestedAt" DESC, a."approvalId") FROM (
          SELECT ${APPROVAL_COLS} ${APPROVAL_FROM} WHERE pa.record_id = ${recordId} AND pa.principal_id = ${actor.principalId}) a), '[]'::jsonb) AS approvals`);
    const rec = r?.rec;
    if (!rec) return null;
    const boards = await boardsById(tx, actor, [rec.board_id, ...r!.links.map((l) => l.board_id)]);
    const board = boards[rec.board_id];
    if (!board) return null;
    const fields = board.fields.filter((f) => !isLinkType(f.type));
    const linkFields = board.fields.filter((f) => isLinkType(f.type));
    const links: LinkGroup[] = linkFields.map((field) => ({
      field,
      items: r!.links.filter((l) => l.field_id === field.id).map((l) => ({
        id: l.target_id, displayId: l.display_id, title: l.title, boardId: l.board_id, reference: l.reference, values: l.values ?? {},
      })),
    }));
    return {
      record: {
        id: rec.record_id, boardId: rec.board_id, displayId: rec.display_id, title: rec.title, values: rec.values ?? {},
        following: (rec.followers ?? []).includes(actor.principalId), reference: rec.reference,
      },
      board, fields, links, boards,
      unreadStatus: !rec.reference && r!.unread_status,
      comments: rec.reference ? [] : r!.comments.map((c) => ({
        id: c.comment_id, parentId: c.parent_id, authorName: c.author_name, authorIsClient: c.author_is_client, body: c.body,
        createdAt: c.created_at, editedAt: c.edited_at, deleted: !!c.deleted_at, files: c.files ?? [], unread: !!c.unread && !c.deleted_at,
      })),
      history: rec.reference ? [] : r!.history.map((h) => ({ id: h.event_field_id, fieldId: h.field_id, attr: h.attr, at: h.at, before: h.before, after: h.after })),
      approvals: rec.reference ? [] : r!.approvals,
    };
  });
}

/** What waits on this contact first. */
export async function portalApprovals(actor: PortalActor): Promise<{ awaiting: ApprovalItem[]; past: ApprovalItem[] }> {
  return withPortalRead(actor, async (tx) => {
    const r = await q<ApprovalItem>(tx, sql`
      SELECT ${APPROVAL_COLS} ${APPROVAL_FROM} WHERE pa.principal_id = ${actor.principalId}
      ORDER BY pa.awaiting DESC, CASE WHEN pa.awaiting THEN pa.due_at END ASC, COALESCE(pa.decided_at, pa.resolved_at, pa.requested_at) DESC, pa.approval_id
      LIMIT 200`);
    return { awaiting: r.filter((a) => a.awaiting), past: r.filter((a) => !a.awaiting) };
  });
}

/** Null when the board takes no requests from them. */
export async function portalRequestForm(actor: PortalActor, boardId: Id): Promise<{ board: BoardMeta; form: RequestFormMeta; fields: PortalFieldMeta[] } | null> {
  if (!isPortalId(boardId)) return null;
  return withPortalRead(actor, async (tx) => {
    const board = (await boardsById(tx, actor, [boardId]))[boardId];
    if (!board || board.reference || !board.requestForm) return null;
    const byId = new Map(board.fields.map((f) => [f.id, f]));
    const fields = board.requestForm.fields.flatMap((id) => (byId.get(id) ? [byId.get(id)!] : []));
    return { board, form: board.requestForm, fields };
  });
}

/**
 * Only a file in an exposed file field of a record (or catalogue row) in the account's copy, or on a
 * client-visible comment there. Never a card attachment.
 */
export async function portalFile(actor: PortalActor, fileId: Id): Promise<PortalFile | null> {
  if (!isPortalId(fileId)) return null;
  return withPortalRead(actor, async (tx) => {
    // The portal's driver would JSON-encode a jsonb parameter a second time: sent as text, cast here.
    const want = JSON.stringify([{ id: fileId.toLowerCase() }]);
    const [hit] = await q<{ f: PortalFile | null }>(tx, sql`
      SELECT COALESCE(
        (SELECT x FROM portal_record pr JOIN portal_field pf ON pf.board_id = pr.board_id AND pf.type = 'file',
                LATERAL jsonb_array_elements(COALESCE(pr."values" -> pf.field_id::text, '[]'::jsonb)) x
         WHERE pr."values" -> pf.field_id::text @> ${want}::text::jsonb AND x ->> 'id' = ${fileId.toLowerCase()} LIMIT 1),
        (SELECT x FROM portal_comment pc, LATERAL jsonb_array_elements(pc.files) x
         WHERE pc.deleted_at IS NULL AND pc.files @> ${want}::text::jsonb AND x ->> 'id' = ${fileId.toLowerCase()} LIMIT 1)
      ) AS f`);
    const f = hit?.f;
    return f && typeof f.id === "string" ? { id: f.id, name: f.name, contentType: f.contentType ?? null, sizeBytes: f.sizeBytes ?? null } : null;
  });
}

/** In stage order; null without a board-view status. */
export function kanbanColumns(board: BoardMeta, rows: RowItem[]): Array<{ stage: { id: string; label: string; colour: string; category: string }; rows: RowItem[] }> | null {
  const status = resolveLayout(board.fields, board.layout).kanban;
  if (!status) return null;
  const stages = (status.display.stages ?? []).filter((s) => !s.archived);
  const unstaged: RowItem[] = [];
  const cols = stages.map((stage) => ({ stage, rows: [] as RowItem[] }));
  for (const row of rows) {
    const s = stageOf(status, row.values[status.id]);
    (cols.find((c) => c.stage.id === s?.id)?.rows ?? unstaged).push(row);
  }
  if (unstaged.length) cols.push({ stage: { id: "", key: "", label: "No stage", colour: "grey", category: "" }, rows: unstaged });
  return cols;
}

export { displayNumber };
