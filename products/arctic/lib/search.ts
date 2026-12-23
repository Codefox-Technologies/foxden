import "server-only";
import type { Meeting } from "./types";
import { type Role, type Visibility } from "@codefox/shared/access";
import { clampLimit } from "@codefox/shared/list/params";
import type { SessionCtx } from "./auth";
import type postgres from "postgres";
import type { Sql } from "./db";
import { transcriptIndexTermSets } from "./transcript-crypto";
import { contentIndexTermSets } from "./sealed-content";
import { decodeListedRow, meetingTermSets, type SealedMeetingRow } from "./meeting-seal";

/**
 * Every read goes through {@link visibleToViewer}. Meetings match on a `simple` tsvector: every word required,
 * as a prefix, no stemming, accents kept. Transcript, chat and a private meeting's own content are encrypted,
 * so they match whole words by keyed hash, accents folded: no prefixes and no snippet. A meeting found only
 * that way ranks 0; equal ranks come newest first.
 */

/**
 * In the viewer's org, and shared with the org, shared with admins and the viewer is one, or created by the
 * viewer. Stricter than lib/db.ts on purpose: someone only named on a private meeting's invite does not find
 * it here.
 */
function visibleToViewer(db: Sql, ctx: { orgId: string; userId?: string; role?: Role }) {
  return db`m.org_id = ${ctx.orgId}
    and (m.visibility = 'org'
      or (m.visibility = 'admins' and ${ctx.role === "admin" ? 1 : 0}::int = 1)
      or m.created_by = ${ctx.userId ?? null})`;
}

export interface SearchFilters {
  q?: string;
  platform?: "google_meet" | "zoom" | "teams" | "unknown";
  fromISO?: string;
  toISO?: string;
  personEmail?: string;
  topic?: string;
  visibility?: Visibility;
  /**
   * `"mine"`: everything this user created, whatever its visibility. `"org"`: everything shared with the org. It
   * only narrows: it is added to the visibility rule, never in its place.
   */
  scope?: "mine" | "org";
  cursor?: string;
  /** Default 20, cap 50. */
  limit?: number;
}

export interface MeetingSearchResult {
  /** No transcript, no enhancedNotes. */
  meeting: Meeting;
  /** 0 without a query; higher is better. */
  rank: number;
  /** Null without a query. */
  snippet: string | null;
}

export interface PersonSummary {
  email: string;
  displayName?: string;
  image?: string;
  userId?: string;
  isOrgMember: boolean;
  meetingCount: number;
  /** ISO, the latest meeting this person attended. */
  lastSeenAt: string;
}

export interface SearchExecutor {
  searchMeetings(
    ctx: SessionCtx,
    filters: SearchFilters
  ): Promise<{ results: MeetingSearchResult[]; nextCursor: string | null }>;
  listPeople(
    ctx: SessionCtx,
    opts: { q?: string; limit?: number; cursor?: string }
  ): Promise<{ people: PersonSummary[]; nextCursor: string | null }>;
  /**
   * Of `emails` (lower case): on at least one meeting the viewer can see, never marked a member on any, and not
   * a user of the workspace. Decides who another product may be asked about.
   */
  visibleOutsiders(ctx: SessionCtx, emails: readonly string[]): Promise<string[]>;
}

/** base64 of `{r, i}`: a sort rank (page offset, meeting count or epoch ms) and a stable id. */
function encodeCursor(rank: number, id: string): string {
  const payload = JSON.stringify({ r: rank, i: id });
  return Buffer.from(payload, "utf8").toString("base64");
}

/** Null for a malformed cursor, which reads as the first page. */
function decodeCursor(cursor: string): { rank: number; id: string } | null {
  if (!cursor || typeof cursor !== "string") return null;
  try {
    const raw = Buffer.from(cursor, "base64").toString("utf8");
    const parsed = JSON.parse(raw) as unknown;
    if (
      !parsed ||
      typeof parsed !== "object" ||
      typeof (parsed as { r?: unknown }).r !== "number" ||
      typeof (parsed as { i?: unknown }).i !== "string"
    ) {
      return null;
    }
    const rank = (parsed as { r: number }).r;
    const id = (parsed as { i: string }).i;
    if (!Number.isFinite(rank) || id.length === 0) return null;
    return { rank, id };
  } catch {
    return null;
  }
}

/** No escaping is needed: the query is a bound parameter, and `arctic_search_query` reads no operators. */
function normalizeQuery(q: string): string {
  return q
    .replace(/[\x00-\x1f\x7f]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

export const SEARCH_LIMIT = { fallback: 20, max: 50 } as const;

/** Mirrors lib/db.ts. */
function stripHeavy(m: Meeting): Meeting {
  return { ...m, transcript: [], enhancedNotes: null };
}

function and(db: Sql, parts: postgres.Fragment[]) {
  return parts.reduce((acc, p) => db`${acc} and ${p}`, db`true`);
}

// Resolved lazily to avoid a circular import.

let _executor: SearchExecutor | null | undefined;
async function getExecutor(): Promise<SearchExecutor | null> {
  if (_executor !== undefined) return _executor;
  const { getDb } = await import("./db");
  const db = getDb();
  _executor = db ? createSearchExecutor(db) : null;
  return _executor;
}

/**
 * `upcoming` and `cancelled` meetings are found too. Imported rows are `private`, so only their owner sees
 * them.
 */
export async function searchMeetings(
  ctx: SessionCtx,
  filters: SearchFilters
): Promise<{ results: MeetingSearchResult[]; nextCursor: string | null }> {
  const exec = await getExecutor();
  if (!exec) return { results: [], nextCursor: null };
  return exec.searchMeetings(ctx, filters);
}

export async function listPeople(
  ctx: SessionCtx,
  opts: { q?: string; limit?: number; cursor?: string } = {}
): Promise<{ people: PersonSummary[]; nextCursor: string | null }> {
  const exec = await getExecutor();
  if (!exec) return { people: [], nextCursor: null };
  return exec.listPeople(ctx, opts);
}

export async function visibleOutsiders(ctx: SessionCtx, emails: readonly string[]): Promise<string[]> {
  const exec = await getExecutor();
  if (!exec) return [];
  return exec.visibleOutsiders(ctx, emails);
}

export function createSearchExecutor(db: Sql): SearchExecutor {
  return {
    async searchMeetings(ctx, filters) {
      const rawQ = filters.q ? normalizeQuery(filters.q) : "";
      const useQuery = rawQ.length > 0;
      const limit = clampLimit(filters.limit, SEARCH_LIMIT);

      // A page offset: the rank is a computed score, and comparing on it would mean computing it twice.
      const decoded = filters.cursor ? decodeCursor(filters.cursor) : null;
      const offset = decoded ? Math.max(0, Math.floor(decoded.rank)) : 0;

      const clauses: postgres.Fragment[] = [visibleToViewer(db, ctx)];

      if (useQuery) {
        // The meeting's own text, a transcript segment or a chat message. Encrypted text matches by keyed hash: a
        // segment matches when it has every term of any one key's set.
        const termSets = transcriptIndexTermSets(rawQ);
        const anyOf = (col: string, sets: string[][]) =>
          sets.map((set) => db`${db(col)} @> ${set}::text[]`).reduce((acc, p) => db`${acc} or ${p}`);
        const meetingSets = meetingTermSets(rawQ);
        const chatSets = contentIndexTermSets("chat", rawQ);
        const transcriptArm = termSets
          ? db`or exists (select 1 from transcript_segments t
                           where t.meeting_id = m.id
                             and (${termSets
                               .map((set) => db`t.bi_terms @> ${set}::text[]`)
                               .reduce((acc, p) => db`${acc} or ${p}`)}))`
          : db``;
        // A private meeting's own words: its tsvector holds none of them.
        const ownArm = meetingSets ? db`or (${anyOf("m.bi_terms", meetingSets)})` : db``;
        const chatArm = chatSets
          ? db`or exists (select 1 from meeting_chat_messages c
                           where c.meeting_id = m.id and (${anyOf("c.bi_terms", chatSets)}))`
          : db``;
        clauses.push(db`(
          m.search_tsv @@ query
          ${ownArm}
          ${transcriptArm}
          ${chatArm}
        )`);
      }
      if (filters.platform) clauses.push(db`m.data->>'platform' = ${filters.platform}`);
      if (filters.fromISO) clauses.push(db`m.started_at >= ${filters.fromISO}`);
      if (filters.toISO) clauses.push(db`m.started_at <= ${filters.toISO}`);
      if (filters.visibility) clauses.push(db`m.visibility = ${filters.visibility}`);
      // Added to the visibility clause above, never in its place. "mine" is about who created it, whatever the
      // visibility.
      if (filters.scope === "mine") {
        clauses.push(db`m.created_by = ${ctx.userId ?? null}`);
      } else if (filters.scope === "org") {
        clauses.push(db`m.visibility = 'org'`);
      }
      if (filters.personEmail) {
        clauses.push(db`exists (
          select 1 from jsonb_array_elements(arctic_arr(m.data->'invitedAttendees')) att
           where lower(att->>'email') = ${filters.personEmail.toLowerCase()})`);
      }
      if (filters.topic) {
        clauses.push(db`exists (
          select 1 from jsonb_array_elements_text(arctic_arr(m.data->'summary'->'topics')) tp
           where lower(tp) = ${filters.topic.toLowerCase()})`);
      }

      // A meeting found only through chat or transcript gets 0 and no snippet: ts_headline would return its opening
      // words.
      const rows = useQuery
        ? await db<(SealedMeetingRow & { row_id: string; search_rank: number | null; snippet: string | null })[]>`
            select m.id as row_id, m.data, m.sealed, m.sealed_key_id,
                   case when m.search_tsv @@ query then ts_rank(m.search_tsv, query) else 0 end as search_rank,
                   case when m.search_tsv @@ query
                        then ts_headline('simple', arctic_meeting_search_text(m.data), query,
                               'StartSel=<mark>, StopSel=</mark>, MaxWords=25, MinWords=10, ShortWord=1, MaxFragments=1')
                   end as snippet
              from meetings m
             cross join arctic_search_query(${rawQ}) as query
             where ${and(db, clauses)}
             order by search_rank desc, m.started_at desc, m.id asc
             limit ${limit + 1} offset ${offset}`
        : await db<(SealedMeetingRow & { row_id: string; search_rank: number | null; snippet: string | null })[]>`
            select m.id as row_id, m.data, m.sealed, m.sealed_key_id, 0 as search_rank, null::text as snippet
              from meetings m
             where ${and(db, clauses)}
             order by m.started_at desc, m.id asc
             limit ${limit + 1} offset ${offset}`;

      const hasMore = rows.length > limit;
      const visible = hasMore ? rows.slice(0, limit) : rows;
      const results: MeetingSearchResult[] = visible.map((r) => ({
        meeting: stripHeavy(decodeListedRow(r)),
        rank: Number(r.search_rank) || 0,
        snippet: r.snippet ?? null,
      }));

      let nextCursor: string | null = null;
      if (hasMore && visible.length > 0) {
        const last = visible[visible.length - 1];
        nextCursor = encodeCursor(offset + visible.length, last.row_id);
      }

      return { results, nextCursor };
    },

    async listPeople(ctx, { q, limit, cursor }) {
      const rawQ = q ? normalizeQuery(q) : "";
      const useQuery = rawQ.length > 0;
      const lim = clampLimit(limit, SEARCH_LIMIT);
      const decoded = cursor ? decodeCursor(cursor) : null;
      const offset = decoded ? Math.max(0, Math.floor(decoded.rank)) : 0;

      // The visibility clause is on the meeting scan, so another org's row is never joined in. `isOrgMember` has
      // been stored as a boolean, a string and a number, so it is compared as text. `%` and `_` in the query act as
      // wildcards.
      const like = `%${rawQ.toLowerCase()}%`;
      const outerWhere = useQuery
        ? db`(email like ${like} or lower(coalesce(display_name, '')) like ${like})`
        : db`true`;

      const rows = await db<{
        email: string;
        display_name: string | null;
        image: string | null;
        user_id: string | null;
        is_org_member: boolean;
        meeting_count: number;
        last_seen_at: string;
      }[]>`
        with base as (
          select
            lower(att->>'email') as email,
            max(att->>'displayName') as display_name,
            max(coalesce(pi.image_url, u.image, att->>'image')) as image,
            max(u.id) as user_id,
            bool_or(coalesce(att->>'isOrgMember', '') in ('true', '1')) as is_org_member,
            count(distinct m.id) as meeting_count,
            max(m.started_at) as last_seen_at
          from meetings m
          cross join jsonb_array_elements(arctic_arr(m.data->'invitedAttendees')) att
          left join users u
            on lower(u.email) = lower(att->>'email')
            and u.org_id = m.org_id
          left join people_images pi
            on pi.org_id = m.org_id
            and pi.email = lower(att->>'email')
          where ${visibleToViewer(db, ctx)}
            and coalesce(att->>'email', '') <> ''
          group by lower(att->>'email')
        )
        select email, display_name, image, user_id, is_org_member, meeting_count, last_seen_at
        from base
        where ${outerWhere}
        order by meeting_count desc, last_seen_at desc, email asc
        limit ${lim + 1} offset ${offset}`;

      const hasMore = rows.length > lim;
      const visible = hasMore ? rows.slice(0, lim) : rows;
      const people: PersonSummary[] = visible.map((r) => ({
        email: r.email,
        displayName: r.display_name ?? undefined,
        image: r.image ?? undefined,
        userId: r.user_id ?? undefined,
        isOrgMember: r.is_org_member === true,
        meetingCount: Number(r.meeting_count) || 0,
        lastSeenAt: new Date(r.last_seen_at).toISOString(),
      }));

      let nextCursor: string | null = null;
      if (hasMore && visible.length > 0) {
        const last = visible[visible.length - 1];
        nextCursor = encodeCursor(offset + visible.length, last.email);
      }

      return { people, nextCursor };
    },

    async visibleOutsiders(ctx, emails) {
      const asked = [...new Set(emails.map((e) => e.trim().toLowerCase()).filter((e) => e.includes("@")))];
      if (asked.length === 0) return [];
      // An address counts only through meetings this viewer can see, and one marked a member on any of them is a
      // colleague, never asked about.
      const rows = await db<{ email: string }[]>`
        select seen.email
        from (
          select lower(att->>'email') as email
          from meetings m
          cross join jsonb_array_elements(arctic_arr(m.data->'invitedAttendees')) att
          where ${visibleToViewer(db, ctx)}
            and lower(att->>'email') = any(${asked}::text[])
          group by 1
          having not bool_or(coalesce(att->>'isOrgMember', '') in ('true', '1'))
        ) seen
        where not exists (select 1 from users u where u.org_id = ${ctx.orgId} and lower(u.email) = seen.email)`;
      return rows.map((r) => r.email);
    },
  };
}
