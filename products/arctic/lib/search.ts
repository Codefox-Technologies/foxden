import "server-only";
import type { Meeting } from "./types";
import type { SourceFilter } from "./import/origin";
import { type Role, type Visibility } from "@codefox/shared/access";
import { clampLimit } from "@codefox/shared/list/params";
import type { SessionCtx } from "./auth";
import type postgres from "postgres";
import type { Sql } from "./db";
import { transcriptIndexTermSets } from "./transcript-crypto";

/**
 * Search + people-index queries, over Postgres (lib/schema.pg.sql).
 *
 * The public surface — types, function signatures, cursor encoding, snippet
 * marker syntax — is unchanged from the SQLite executor this replaced, so the
 * routes and hooks keep working without touching them.
 *
 * Every helper filters on {@link visibleToViewer} — `org_id = ctx.orgId` AND
 * the viewer's sharing-level predicate — no shortcut. It is one fragment used
 * by all five read paths, so adding a rung cannot leave one of them behind.
 *
 * How matching works, and where it differs from what a person might expect:
 *   - Meetings and chat carry a generated tsvector (`search_tsv`) built with
 *     the `simple` configuration: lower-cased, NO stemming and no stop words.
 *     A search word matches as a prefix ("meet" finds "meeting", "pric" finds
 *     "pricing") but is never stemmed ("price" does not find "pricing").
 *     Punctuation is a word break before indexing, so "jane@acme.com" is the
 *     three words jane, acme, com. Accents are kept: "cafe" does not find
 *     "café". The query goes through `arctic_search_query` (each word a
 *     quoted prefix literal on the same normalisation): every word required,
 *     nothing typed is an operator.
 *   - Transcript text is encrypted at rest, so its arm matches keyed hashes of
 *     the query's words against the blind index (`bi_terms`,
 *     lib/transcript-crypto.ts). That arm is whole-word AND (a keyed hash has
 *     no prefixes), but its words are accent-folded.
 *   - Rank is `ts_rank` over the meeting's own text (higher = better); a
 *     meeting found only through its chat or transcript ranks 0 and has no
 *     snippet, as before. Equal ranks come back newest first.
 *   - No trigram fuzzy match — see `listPeople` for the substring fallback.
 *   - Cursor pagination uses OFFSET (opaque via base64) rather than keyset; the
 *     rank is a real-valued score that would need a tiebreaker to keyset
 *     against robustly. See comments in `searchMeetings`.
 */

/**
 * Who may see a meeting, as SQL. Alias `m` throughout, matching every query in
 * this file: in the viewer's org AND (shared with the org, shared with admins
 * and the viewer is one, or created by the viewer).
 *
 * One deliberate difference from the equivalent predicate in `lib/db.ts`:
 * **no participant arm.** Search has never surfaced a private meeting to
 * somebody merely named on its invite, only to its owner. That is stricter
 * than `canViewMeeting`, so it fails closed, and widening it here would be a
 * change to what search returns rather than part of the ladder work.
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
  /** Notetaker, any import, or one kind of import. */
  source?: SourceFilter;
  fromISO?: string;
  toISO?: string;
  personEmail?: string;
  topic?: string;
  visibility?: Visibility;
  /**
   * Whose meetings to look at. `"mine"` = everything this user created,
   * whatever its visibility (org-visible meetings they dispatched included —
   * the old "only mine" chip mapped to `visibility: 'private'` and silently
   * dropped those). `"org"` = everything shared with the org, theirs or not.
   * Purely a NARROWING filter: it is ANDed onto the tenancy clause, which
   * always applies, so no scope value can ever widen what a caller sees.
   */
  scope?: "mine" | "org";
  /** Opaque base64 cursor from a prior page. */
  cursor?: string;
  /** Page size, default 20, cap 50. */
  limit?: number;
}

export interface MeetingSearchResult {
  /** Stripped shape — no transcript, no enhancedNotes. */
  meeting: Meeting;
  /** ts_rank score when q is set; 0 otherwise. Higher is a better match. */
  rank: number;
  /** ts_headline snippet of the best match; null when no q. */
  snippet: string | null;
}

export interface PersonSummary {
  email: string;
  displayName?: string;
  image?: string;
  userId?: string;
  isOrgMember: boolean;
  meetingCount: number;
  /** ISO timestamp of the most recent meeting this person attended. */
  lastSeenAt: string;
}

export interface PersonDetail extends PersonSummary {
  /** ISO timestamp of the earliest meeting this person attended. */
  firstSeenAt: string;
  /** Top 5 topics (by count) from summaries across their meetings. */
  topics: string[];
  /** Top 10 recent meetings the person attended, stripped list shape. */
  recentMeetings: Meeting[];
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
  getPerson(ctx: SessionCtx, email: string): Promise<PersonDetail | null>;
}

/**
 * Opaque cursor: base64-encoded `{r, i}` where `r` is a numeric sort-rank
 * (page offset, meeting_count, or epoch millis depending on the query) and
 * `i` is a stable id (meeting.id or lower-cased email). Signature and
 * behaviour are the route contract; the pure tests pin them.
 */
export function encodeCursor(rank: number, id: string): string {
  const payload = JSON.stringify({ r: rank, i: id });
  return Buffer.from(payload, "utf8").toString("base64");
}

/**
 * Decode a cursor produced by encodeCursor. Returns null on any parse/shape
 * error — malformed cursors are treated as "no cursor" (first page) rather
 * than crashing the request.
 */
export function decodeCursor(cursor: string): { rank: number; id: string } | null {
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

/**
 * Lightweight query normaliser: trim, collapse whitespace, strip control chars.
 * No escaping is needed after it: the query reaches Postgres as a bound
 * parameter to `arctic_search_query`, which reads no operators.
 */
export function normalizeQuery(q: string): string {
  return q
    .replace(/[\x00-\x1f\x7f]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

/** Search and people pages: 20 a page unless asked, never more than 50. */
export const SEARCH_LIMIT = { fallback: 20, max: 50 } as const;

/** Drop the heavy fields the list view never renders. Mirror of lib/db.ts. */
function stripHeavy(m: Meeting): Meeting {
  return { ...m, transcript: [], enhancedNotes: null };
}

/** AND a list of conditions into one fragment (`true` when empty). */
function and(db: Sql, parts: postgres.Fragment[]) {
  return parts.reduce((acc, p) => db`${acc} and ${p}`, db`true`);
}

// ---- Free-function exports (share one lazily-built executor) -----------------
//
// The routes call these as plain functions rather than instantiating an
// executor themselves. We resolve the db handle from lib/db.ts lazily to
// sidestep the circular import at module init.

let _executor: SearchExecutor | null | undefined;
async function getExecutor(): Promise<SearchExecutor | null> {
  if (_executor !== undefined) return _executor;
  const { getDb } = await import("./db");
  const db = getDb();
  _executor = db ? createSearchExecutor(db) : null;
  return _executor;
}

/**
 * @see SearchExecutor.searchMeetings
 *
 * Calendar-imported `upcoming`/`cancelled` meetings are deliberately
 * searchable even though they have no notes/transcript yet — finding "when is
 * my design review" by title is a feature. Privacy holds: imported rows are
 * `private`, so only their owner ever sees them in results.
 */
export async function searchMeetings(
  ctx: SessionCtx,
  filters: SearchFilters
): Promise<{ results: MeetingSearchResult[]; nextCursor: string | null }> {
  const exec = await getExecutor();
  if (!exec) return { results: [], nextCursor: null };
  return exec.searchMeetings(ctx, filters);
}

/** @see SearchExecutor.listPeople */
export async function listPeople(
  ctx: SessionCtx,
  opts: { q?: string; limit?: number; cursor?: string } = {}
): Promise<{ people: PersonSummary[]; nextCursor: string | null }> {
  const exec = await getExecutor();
  if (!exec) return { people: [], nextCursor: null };
  return exec.listPeople(ctx, opts);
}

/** @see SearchExecutor.getPerson */
export async function getPerson(
  ctx: SessionCtx,
  email: string
): Promise<PersonDetail | null> {
  const exec = await getExecutor();
  if (!exec) return null;
  return exec.getPerson(ctx, email);
}

/**
 * Build the executor bound to a postgres.js handle. Kept exported so tests can
 * point it at a throwaway database.
 */
export function createSearchExecutor(db: Sql): SearchExecutor {
  return {
    async searchMeetings(ctx, filters) {
      const rawQ = filters.q ? normalizeQuery(filters.q) : "";
      const useQuery = rawQ.length > 0;
      const limit = clampLimit(filters.limit, SEARCH_LIMIT);

      // Cursor is an opaque page-offset for now. ts_rank is a real-valued
      // score that would need `(score, id)` keyset tiebreaks to be robust, and
      // it is computed per row rather than stored, so comparing against it in
      // WHERE means evaluating it twice. OFFSET is coarser but correct — the
      // cursor is base64({r: offset, i: last-id}) so a future patch can swap
      // in keyset without breaking the wire format.
      const decoded = filters.cursor ? decodeCursor(filters.cursor) : null;
      const offset = decoded ? Math.max(0, Math.floor(decoded.rank)) : 0;

      const clauses: postgres.Fragment[] = [visibleToViewer(db, ctx)];

      if (useQuery) {
        // Meeting-level OR transcript-segment OR chat-message level match.
        // Transcript text is encrypted at rest, so its arm matches keyed
        // hashes of the query's words in the blind index instead
        // (lib/transcript-crypto.ts): a segment matches when its terms
        // contain every term of any one key's set. A query with no words has
        // no transcript arm.
        const termSets = transcriptIndexTermSets(rawQ);
        const transcriptArm = termSets
          ? db`or exists (select 1 from transcript_segments t
                           where t.meeting_id = m.id
                             and (${termSets
                               .map((set) => db`t.bi_terms @> ${set}::text[]`)
                               .reduce((acc, p) => db`${acc} or ${p}`)}))`
          : db``;
        clauses.push(db`(
          m.search_tsv @@ query
          ${transcriptArm}
          or exists (select 1 from meeting_chat_messages c
                      where c.meeting_id = m.id and c.search_tsv @@ query)
        )`);
      }
      if (filters.platform) clauses.push(db`m.data->>'platform' = ${filters.platform}`);
      if (filters.source === "notetaker") clauses.push(db`coalesce(m.data->>'source', 'manual') <> 'import'`);
      else if (filters.source === "imported") clauses.push(db`m.data->>'source' = 'import'`);
      else if (filters.source) {
        clauses.push(db`m.data->>'source' = 'import' and m.data->'import'->>'kind' = ${filters.source}`);
      }
      if (filters.fromISO) clauses.push(db`m.started_at >= ${filters.fromISO}`);
      if (filters.toISO) clauses.push(db`m.started_at <= ${filters.toISO}`);
      if (filters.visibility) clauses.push(db`m.visibility = ${filters.visibility}`);
      // Scope narrows on top of the tenancy clause above — never instead of
      // it. "mine" is an ownership filter (any visibility), which is why it
      // can't be expressed through `visibility` at all. Unknown values fall
      // through as no filter; the route drops them before they get here.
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

      // Rank + snippet come from the meeting's own text when there's a query;
      // a meeting found only through chat or transcript gets 0 and no snippet
      // (ts_headline would otherwise return the document's opening words, which
      // highlight nothing). Markers match the wire contract.
      const rows = useQuery
        ? await db<{ row_id: string; data: Meeting; search_rank: number | null; snippet: string | null }[]>`
            select m.id as row_id, m.data,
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
        : await db<{ row_id: string; data: Meeting; search_rank: number | null; snippet: string | null }[]>`
            select m.id as row_id, m.data, 0 as search_rank, null::text as snippet
              from meetings m
             where ${and(db, clauses)}
             order by m.started_at desc, m.id asc
             limit ${limit + 1} offset ${offset}`;

      const hasMore = rows.length > limit;
      const visible = hasMore ? rows.slice(0, limit) : rows;
      const results: MeetingSearchResult[] = visible.map((r) => ({
        meeting: stripHeavy(r.data),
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

      // Inner rollup: one row per lower(email) with aggregates.
      // jsonb_array_elements explodes invitedAttendees; the tenancy clause is
      // on the meeting scan so a matching row from another org is never
      // joined in. `isOrgMember` has been written as a JSON boolean, a string
      // and a 0/1 number over the years, so it is compared as text.
      //
      // Fuzzy match (was pg_trgm similarity in the first Postgres executor):
      // a case-insensitive substring match on email + displayName, both sides
      // lowered. Sort order is (meetingCount DESC, lastSeenAt DESC, email ASC)
      // unconditionally. `%` and `_` in the query act as LIKE wildcards, as
      // they always have here.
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

    async getPerson(ctx, email) {
      const lowered = email.trim().toLowerCase();
      if (!lowered || !lowered.includes("@")) return null;

      // Rollup filtered to one email. Same tenancy clause as listPeople so we
      // never surface a person only-visible in another org.
      const [summaryRow] = await db<{
        email: string;
        display_name: string | null;
        image: string | null;
        user_id: string | null;
        is_org_member: boolean;
        meeting_count: number;
        last_seen_at: string;
        first_seen_at: string;
      }[]>`
        select
          lower(att->>'email') as email,
          max(att->>'displayName') as display_name,
          max(coalesce(pi.image_url, u.image, att->>'image')) as image,
          max(u.id) as user_id,
          bool_or(coalesce(att->>'isOrgMember', '') in ('true', '1')) as is_org_member,
          count(distinct m.id) as meeting_count,
          max(m.started_at) as last_seen_at,
          min(m.started_at) as first_seen_at
        from meetings m
        cross join jsonb_array_elements(arctic_arr(m.data->'invitedAttendees')) att
        left join users u
          on lower(u.email) = lower(att->>'email')
          and u.org_id = m.org_id
        left join people_images pi
          on pi.org_id = m.org_id
          and pi.email = lower(att->>'email')
        where ${visibleToViewer(db, ctx)}
          and lower(att->>'email') = ${lowered}
        group by lower(att->>'email')
        limit 1`;

      if (!summaryRow) return null;

      // Top-5 topics across the person's meetings — attendees and topics each
      // exploded, as two lateral joins.
      const topicRows = await db<{ topic: string; n: number }[]>`
        select lower(tp) as topic, count(*) as n
        from meetings m
        cross join jsonb_array_elements(arctic_arr(m.data->'invitedAttendees')) att
        cross join jsonb_array_elements_text(arctic_arr(m.data->'summary'->'topics')) tp
        where ${visibleToViewer(db, ctx)}
          and lower(att->>'email') = ${lowered}
          and tp <> ''
        group by lower(tp)
        order by n desc, topic asc
        limit 5`;

      // Recent meetings the person attended. `exists` rather than a join, so
      // a meeting that lists the attendee twice still comes back once.
      const meetingRows = await db<{ data: Meeting }[]>`
        select m.data
        from meetings m
        where ${visibleToViewer(db, ctx)}
          and exists (select 1 from jsonb_array_elements(arctic_arr(m.data->'invitedAttendees')) att
                       where lower(att->>'email') = ${lowered})
        order by m.started_at desc
        limit 10`;

      return {
        email: summaryRow.email,
        displayName: summaryRow.display_name ?? undefined,
        image: summaryRow.image ?? undefined,
        userId: summaryRow.user_id ?? undefined,
        isOrgMember: summaryRow.is_org_member === true,
        meetingCount: Number(summaryRow.meeting_count) || 0,
        lastSeenAt: new Date(summaryRow.last_seen_at).toISOString(),
        firstSeenAt: new Date(summaryRow.first_seen_at).toISOString(),
        topics: topicRows.map((r) => r.topic),
        recentMeetings: meetingRows.map((r) => stripHeavy(r.data)),
      };
    },
  };
}
