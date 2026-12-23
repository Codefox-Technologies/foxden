import { sql, type SQL } from "drizzle-orm";
import type { Actor } from "@/lib/access/actor";
import { loadAccessScope, type AccessScope } from "@/lib/access/boards";
import { participantReach } from "@/lib/access/decision";
import { onLiveBoard, recordReadPredicate } from "@/lib/access/predicate";
import { rows, type Tx } from "@/lib/db/tx";
import { isUuid } from "@/lib/ids";
import { ident } from "../ddl/manager";
import { loadTypeDefs } from "../defs";
import { notFound } from "../errors";
import { normalise } from "../normalise";
import { listableBoardIds } from "../query/list";
import type { FieldDef, Id, ObjectTypeDef } from "../types";
import { textFields } from "./sync";

/**
 * Leak rules, all enforced in ONE SQL statement:
 * - every hit joins back to its type table and ANDs recordReadPredicate, so counts and ranks are computed
 * only over readable records;
 * - matching and snippets use only slots the actor may see (`searchableFields`);
 * - archived records are left out;
 * - a board the actor can't list is `not_found`, exactly like an unknown id.
 */
export interface SearchQuery {
  q: string;
  /** In-board search. */
  boardId?: Id;
  /** Page only this type (counts still cover every type). */
  typeId?: Id;
  limit?: number;   // At most 50, default 20
  offset?: number;  // At most 1000
}

export interface SnippetPart { text: string; match: boolean }
export interface SearchHit {
  recordId: Id; displayId: string; title: string; titleParts: SnippetPart[];
  /** Only when the reader holds the board: a participant-only hit names no board. */
  typeId: Id; typeName: string; boardId: Id | null; boardName: string | null;
  snippet: { fieldKey: string; fieldName: string; parts: SnippetPart[] } | null;
  score: number;
}
export interface SearchResult {
  q: string;
  hits: SearchHit[];
  total: number;
  byType: Array<{ typeId: Id; typeName: string; count: number }>;
}

export const MAX_SEARCH_LIMIT = 50;
export const MAX_SEARCH_OFFSET = 1000;
/**
 * At most this many best-ranked matching slots per query, within SEARCH_TIMEOUT_MS. Accepted: a
 * participant-only reader of a type still scans all that type's matches.
 */
export const MAX_SEARCH_CANDIDATES = 5_000;
export const SEARCH_TIMEOUT_MS = 3_000;
const MAX_WORDS = 8;
const EMPTY = (q: string): SearchResult => ({ q, hits: [], total: 0, byType: [] });

/** The ONE place to narrow what a reader may match on and be quoted from. */
export function searchableFields(scope: AccessScope, defs: ObjectTypeDef): FieldDef[] {
  return textFields(defs).filter((f) => !scope.rules.hidden.has(f.id));
}

/** Normalised the same way as the documents. */
export function queryWords(q: string): string[] {
  return normalise(q).split(/[^\p{L}\p{N}]+/u).filter(Boolean);
}

/** By a granted board of it, or a participant path. */
function typeReachable(scope: AccessScope, defs: ObjectTypeDef): boolean {
  for (const b of scope.grants.keys()) if (scope.boards.get(b)?.objectTypeId === defs.id) return true;
  return participantReach(scope, defs);
}

const DISPLAY_ID = /^\s*([A-Za-z][A-Za-z0-9]*)-(\d{1,15})\s*$/;

export async function searchRecords(tx: Tx, actor: Actor, query: SearchQuery): Promise<SearchResult> {
  const text = (query.q ?? "").slice(0, 200);
  // The workspace index holds every text field's words, hidden columns included, so a public link's reader
  // never searches it: only its own view, through listRecords.
  if (actor.principal.kind === "public") return EMPTY(text);
  const words = queryWords(text).slice(0, MAX_WORDS);
  const scope = await loadAccessScope(tx, actor);

  let boardFilter: Id | null = null;
  let typeIds: Id[];
  if (query.boardId !== undefined) {
    const b = isUuid(query.boardId) ? scope.boards.get(query.boardId) : undefined;
    if (!b || !(await listableBoardIds(tx, scope, b.objectTypeId)).includes(b.id)) throw notFound("board");
    boardFilter = b.id;
    typeIds = [b.objectTypeId];
  } else {
    typeIds = (await rows<{ id: Id }>(tx, sql`
      SELECT id FROM object_type WHERE workspace_id = ${actor.principal.workspaceId} AND archived_at IS NULL ORDER BY id`)).map((r) => r.id);
  }
  if (!words.length) return EMPTY(text);

  const defsList: ObjectTypeDef[] = [];
  for (const id of typeIds) {
    const d = await loadTypeDefs(tx, id);
    if (typeReachable(scope, d)) defsList.push(d);
  }
  if (!defsList.length) return EMPTY(text);
  const byId = new Map(defsList.map((d) => [d.id, d]));

  const idMatch = DISPLAY_ID.exec(text);
  // Every word must match SOMEWHERE in the record, each as a prefix.
  const wordCols = sql.join(words.map((_, i) => sql`m.${sql.identifier(`w${i}`)}`), sql`, `);
  const branches: SQL[] = [];
  for (const d of defsList) {
    const fields = searchableFields(scope, d);
    const slot = fields.length
      ? sql`(m.field_id IS NULL OR m.field_id = ANY(ARRAY[${sql.join(fields.map((f) => sql`${f.id}`), sql`, `)}]::uuid[]))`
      : sql`m.field_id IS NULL`;
    const visible = sql`r.archived_at IS NULL AND ${recordReadPredicate(scope, d, "r")} AND ${onLiveBoard(scope, "r")}${boardFilter ? sql` AND r.board_id = ${boardFilter}::uuid` : sql``}`;
    // A broad prefix can match thousands of slots even when Postgres estimates one, so look up each candidate
    // by primary key. LIMIT 1 keeps the planner from rescanning the entire board for each slot.
    const records = boardFilter
      ? sql`LATERAL (SELECT * FROM ${ident(d.tableName)} WHERE id = m.record_id LIMIT 1) r ON true`
      : sql`${ident(d.tableName)} r ON r.id = m.record_id`;
    branches.push(sql`
      SELECT m.record_id, m.field_id, m.object_type_id, m.rank, ${wordCols}, r.board_id, r.title, r.number
      FROM m JOIN ${records}
      WHERE m.object_type_id = ${d.id}::uuid AND ${slot} AND ${visible}`);
    if (idMatch && idMatch[1]!.toUpperCase() === d.numberPrefix.toUpperCase())
      branches.push(sql`
        SELECT r.id, NULL::uuid, ${d.id}::uuid, 2::real, ${sql.join(words.map(() => sql`true`), sql`, `)}, r.board_id, r.title, r.number
        FROM ${ident(d.tableName)} r WHERE r.number = ${Number(idMatch[2])}::bigint AND ${visible}`);
  }

  const limit = Math.min(Math.max(1, query.limit ?? 20), MAX_SEARCH_LIMIT);
  const offset = Math.min(Math.max(0, query.offset ?? 0), MAX_SEARCH_OFFSET);
  const pageType = query.typeId && byId.has(query.typeId) ? query.typeId : null;
  const typeList = sql`ARRAY[${sql.join(defsList.map((d) => sql`${d.id}`), sql`, `)}]::uuid[]`;
  // Narrow the scan before ranking: the board searched, else the boards the reader holds, plus, whole, the
  // types a participant grant can reach (their records may sit on any board).
  const granted = [...scope.grants.keys()].filter((b) => byId.has(scope.boards.get(b)?.objectTypeId ?? ""));
  const participantTypes = defsList.filter((d) => participantReach(scope, d)).map((d) => d.id);
  const idArray = (ids: Id[]) => sql`ARRAY[${sql.join(ids.map((i) => sql`${i}`), sql`, `)}]::uuid[]`;
  const scan = boardFilter ? sql`s.board_id = ${boardFilter}::uuid`
    : sql`(${granted.length ? sql`s.board_id = ANY(${idArray(granted)})` : sql`FALSE`}
        OR ${participantTypes.length ? sql`s.object_type_id = ANY(${idArray(participantTypes)})` : sql`FALSE`})`;

  // The caller's transaction gets its timeout setting back after.
  const [{ was }] = await rows<{ was: string }>(tx, sql`SELECT current_setting('statement_timeout') AS was`);
  await tx.execute(sql`SELECT set_config('statement_timeout', ${String(SEARCH_TIMEOUT_MS)}, true)`);
  const out = await rows<{
    kind: "c" | "p"; object_type_id: Id; c: number | null; record_id: Id | null; snip_field: Id | null;
    in_title: boolean | null; score: number | null; board_id: Id | null; title: string | null; number: string | null; body: string | null;
  }>(tx, sql`
    WITH qw AS (SELECT ${sql.join(words.map((w, i) => sql`sechura_search_query(${w}) AS ${sql.identifier(`q${i}`)}`), sql`, `)}),
    qq AS (SELECT *, ${sql.join(words.map((_, i) => sql.identifier(`q${i}`)), sql` || `)} AS qa FROM qw),
    m AS MATERIALIZED (
      SELECT s.record_id, s.field_id, s.object_type_id, ts_rank(s.tsv, qq.qa) AS rank,
        ${sql.join(words.map((_, i) => sql`s.tsv @@ qq.${sql.identifier(`q${i}`)} AS ${sql.identifier(`w${i}`)}`), sql`, `)}
      FROM search_doc s, qq
      WHERE s.workspace_id = ${actor.principal.workspaceId}::uuid AND s.object_type_id = ANY(${typeList}) AND ${scan} AND s.tsv @@ qq.qa
      ORDER BY rank DESC LIMIT ${MAX_SEARCH_CANDIDATES}
    ),
    hits AS (${sql.join(branches, sql` UNION ALL `)}),
    best AS MATERIALIZED (
      SELECT record_id, object_type_id, board_id, title, number,
        bool_or(field_id IS NULL) AS in_title,
        (array_agg(field_id ORDER BY rank DESC) FILTER (WHERE field_id IS NOT NULL))[1] AS snip_field,
        max(rank) + CASE WHEN bool_or(field_id IS NULL) THEN 1 ELSE 0 END AS score
      FROM hits GROUP BY record_id, object_type_id, board_id, title, number
      HAVING ${sql.join(words.map((_, i) => sql`bool_or(${sql.identifier(`w${i}`)})`), sql` AND `)}
    ),
    page AS (
      SELECT * FROM best ${pageType ? sql`WHERE object_type_id = ${pageType}::uuid` : sql``}
      ORDER BY score DESC, record_id LIMIT ${limit} OFFSET ${offset}
    )
    SELECT 'c' AS kind, object_type_id, count(*)::int AS c, NULL::uuid AS record_id, NULL::uuid AS snip_field,
           NULL::boolean AS in_title, NULL::real AS score, NULL::uuid AS board_id, NULL::text AS title, NULL::text AS number, NULL::text AS body
    FROM best GROUP BY object_type_id
    UNION ALL
    SELECT 'p', p.object_type_id, NULL, p.record_id, p.snip_field, p.in_title, p.score::real, p.board_id, p.title, p.number::text, s.body
    FROM page p LEFT JOIN search_doc s ON s.record_id = p.record_id AND s.field_id = p.snip_field`);
  await tx.execute(sql`SELECT set_config('statement_timeout', ${was}, true)`);

  const byType = out.filter((r) => r.kind === "c")
    .map((r) => ({ typeId: r.object_type_id, typeName: byId.get(r.object_type_id)!.name, count: r.c! }))
    .sort((a, b) => b.count - a.count || a.typeName.localeCompare(b.typeName, "en-GB"));
  const hits: SearchHit[] = out.filter((r) => r.kind === "p")
    .sort((a, b) => b.score! - a.score! || (a.record_id! < b.record_id! ? -1 : 1))
    .map((r) => {
      const d = byId.get(r.object_type_id)!;
      const f = r.snip_field ? d.fields.find((x) => x.id === r.snip_field) : undefined;
      const board = scope.grants.has(r.board_id!) ? scope.boards.get(r.board_id!) : undefined;
      return {
        recordId: r.record_id!, displayId: `${d.numberPrefix}-${r.number}`, title: r.title!,
        titleParts: highlight(r.title!, words, 500),
        typeId: d.id, typeName: d.name, boardId: board ? r.board_id! : null, boardName: board?.name ?? null,
        snippet: f && r.body ? { fieldKey: f.key, fieldName: f.name, parts: highlight(r.body, words, 160) } : null,
        score: r.score!,
      };
    });
  return { q: text, hits, total: byType.reduce((n, t) => n + t.count, 0), byType };
}

/**
 * At most `width` characters. A word matches when its normalised form starts with a query word, the
 * tsquery's prefix rule.
 */
export function highlight(body: string, words: string[], width: number): SnippetPart[] {
  const tokens: Array<{ start: number; end: number; match: boolean }> = [];
  for (const m of body.matchAll(/[\p{L}\p{N}\p{M}]+/gu)) {
    const n = normalise(m[0]);
    tokens.push({ start: m.index!, end: m.index! + m[0].length, match: words.some((w) => n.startsWith(w)) });
  }
  const first = tokens.find((t) => t.match);
  let from = 0;
  let to = body.length;
  if (body.length > width) {
    const centre = first ? first.start : 0;
    from = Math.max(0, centre - Math.floor(width / 3));
    to = Math.min(body.length, from + width);
    // No word is cut in half.
    const startTok = tokens.find((t) => t.end > from);
    if (startTok && startTok.start < from) from = startTok.end;
    const endTok = [...tokens].reverse().find((t) => t.start < to);
    if (endTok && endTok.end > to) to = endTok.start;
  }
  const parts: SnippetPart[] = [];
  const push = (text: string, match: boolean) => {
    if (!text) return;
    const last = parts[parts.length - 1];
    if (last && last.match === match) last.text += text;
    else parts.push({ text, match });
  };
  if (from > 0) push("…", false);
  let at = from;
  for (const t of tokens) {
    if (t.end <= from || t.start >= to) continue;
    if (!t.match) continue;
    push(body.slice(at, t.start).replace(/\s+/g, " "), false);
    push(body.slice(t.start, t.end), true);
    at = t.end;
  }
  push(body.slice(at, to).replace(/\s+/g, " "), false);
  if (to < body.length) push("…", false);
  return parts;
}
