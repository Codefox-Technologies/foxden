/**
 * Tend's unlinked mentions (graph rework, "Tend"): pages whose title (or an alias) is written in
 * another page's text with no link between the two, found from the search index (`page_search`,
 * 0006) rather than by reading pages.
 *
 * Access is the whole of the design. Every page the query touches, target or mention, is one of the
 * viewer's readable, untrashed pages (`readableSpaceIds`, the same rule as search and the graph), and
 * a page whose indexed version is credential-flagged is never a mention (its snippet would be a
 * read, §16.4). The "no link" test looks only at links between two such pages, so it says nothing
 * about a page the reader cannot open. A page they cannot read is therefore neither a target, a
 * mention, a snippet nor a count.
 *
 * The work is bounded three ways: at most `CANDIDATES` names are tried (the most recently changed
 * pages first), a name that more than `COMMON` readable pages hold is too common to be a suggestion
 * and is skipped whole, and each target shows at most `MENTIONS` of its mentions.
 *
 * Two kinds of name are not suggestions (the lens's top groups were the Templates space's "Company",
 * "Meeting", "Person" and the like, and a page called "Calls", each matched wherever the plain word appeared): a
 * template is neither a target nor a mention, since a template is a shape to copy, not a page to link; and a one-word
 * name counts only where the text writes it with its own capitals ("Calls", not "calls"), as a page's name is written.
 */
import { sql, type SQL } from "drizzle-orm";
import { driverErrorOf } from "@codefox/shared/http/action.ts";
import { clampLimit } from "@codefox/shared/list/params.ts";
import type { Db, DbOrTx, Tx } from "@/lib/db/client";
import type { MentionTarget } from "@/lib/links/mentions";
import { linkable } from "@/lib/links/parse";
import { everyReaderReads, readableSpaceIds, spacesEveryReaderReads } from "@/lib/links/queries";
import { key as titleKey, resolveTitles } from "@/lib/links/write";
import type { Viewer } from "@/lib/spaces/access";
import { HIT_END, HIT_START } from "@/lib/search/index";

/** Names tried per request. */
export const CANDIDATES = 200;
/** A name held by more readable pages than this is a common word or phrase, not a title worth linking. */
export const COMMON = 25;
/** Mentions shown per target. */
export const MENTIONS = 5;
/** Targets returned unless asked for fewer or more. */
export const DEFAULT_LIMIT = 20;
export const MAX_LIMIT = 50;
/** A name shorter than this is skipped; a one-word name must reach `MIN_WORD`. */
export const MIN_NAME = 4;
export const MIN_WORD = 5;

export interface Mention {
  id: string;
  title: string;
  snippet: string;
}

export interface Suggestion {
  target: { id: string; title: string };
  mentions: Mention[];
}

/** Whether a title or alias is worth looking for: long enough, with a letter, and not a short single word. */
export function usableName(name: string): boolean {
  const t = name.trim();
  if (t.length < MIN_NAME || !/\p{L}/u.test(t)) return false;
  return /\s/.test(t) || t.length >= MIN_WORD;
}

/** A snippet from `ts_headline` with its match marks removed and its whitespace folded. */
export function cleanSnippet(marked: string): string {
  return marked.replaceAll(HIT_START, "").replaceAll(HIT_END, "").replace(/\s+/g, " ").trim();
}

export interface SuggestionRow {
  tid: string;
  target_title: string;
  mid: string;
  title: string;
  snippet: string;
}

/** Rows (one per target name and mention) into targets, a mention once each, the most mentioned first. */
export function groupSuggestions(rows: SuggestionRow[], limit: number): Suggestion[] {
  const byTarget = new Map<string, Suggestion>();
  const seen = new Set<string>();
  for (const r of rows) {
    const s = byTarget.get(r.tid) ?? { target: { id: r.tid, title: r.target_title }, mentions: [] };
    byTarget.set(r.tid, s);
    if (seen.has(`${r.tid}\u0000${r.mid}`)) continue;
    seen.add(`${r.tid}\u0000${r.mid}`);
    s.mentions.push({ id: r.mid, title: r.title, snippet: cleanSnippet(r.snippet) });
  }
  return [...byTarget.values()]
    .map((s) => ({ ...s, mentions: s.mentions.slice(0, MENTIONS) }))
    .sort((a, b) => b.mentions.length - a.mentions.length || a.target.title.localeCompare(b.target.title) || a.target.id.localeCompare(b.target.id))
    .slice(0, limit);
}

const HEADLINE = `StartSel=${HIT_START}, StopSel=${HIT_END}, MaxWords=24, MinWords=10, MaxFragments=1, FragmentDelimiter=" … "`;

/**
 * The unlinked-mentions queue for what `viewer` may read, optionally inside one space (both the
 * target and the mentioning page then lie in it; the caller has checked the space is readable).
 */
export async function unlinkedMentions(db: DbOrTx, viewer: Viewer, opts: { spaceId?: string; limit?: number } = {}): Promise<Suggestion[]> {
  const limit = clampLimit(opts.limit, { fallback: DEFAULT_LIMIT, max: MAX_LIMIT });
  const inSpace = (alias: "t" | "ps") => (opts.spaceId ? sql`AND ${sql.raw(alias)}.space_id = ${opts.spaceId}` : sql``);
  const rows = await db.transaction(async (tx) => {
    // As in search: let the GIN index answer, rather than reading every document to test it.
    await tx.execute(sql`SET LOCAL enable_seqscan = off`);
    return (await tx.execute(sql`
      WITH cand AS (
        SELECT t.page_id AS tid, t.title AS target_title, n.name
          FROM page_search t
          CROSS JOIN LATERAL unnest(ARRAY[t.title] || t.aliases) AS n(name)
         WHERE t.organisation_id = ${viewer.organisationId} AND NOT t.trashed
           AND t.space_id IN ${readableSpaceIds(viewer)} ${inSpace("t")}
           AND NOT EXISTS (SELECT 1 FROM pages tp WHERE tp.id = t.page_id AND tp.template_scope IS NOT NULL)
           AND char_length(btrim(n.name)) >= ${MIN_NAME} AND n.name ~ '[[:alpha:]]'
           AND (n.name ~ '\\s' OR char_length(btrim(n.name)) >= ${MIN_WORD})
           AND numnode(phraseto_tsquery('english', n.name)) > 0
         ORDER BY t.changed_at DESC, t.page_id, n.name
         LIMIT ${CANDIDATES}
      )
      SELECT c.tid, c.target_title, h.mid, h.title,
             ts_headline('english', left(h.headings || E'\n' || h.body, 50000), phraseto_tsquery('english', c.name), ${HEADLINE}) AS snippet
        FROM cand c
        CROSS JOIN LATERAL (
          SELECT x.* FROM (
          SELECT y.*, row_number() OVER (ORDER BY y.changed_at DESC, y.mid) AS rn, count(*) OVER () AS total FROM (
            SELECT ps.page_id AS mid, ps.title, ps.headings, ps.body, ps.changed_at
              FROM page_search ps
             WHERE ps.document @@ phraseto_tsquery('english', c.name)
               AND ps.organisation_id = ${viewer.organisationId} AND NOT ps.trashed AND ps.unsearchable IS NULL
               AND ps.space_id IN ${readableSpaceIds(viewer)} ${inSpace("ps")}
               AND ps.page_id <> c.tid
               AND to_tsvector('english', ps.headings || ' ' || ps.body) @@ phraseto_tsquery('english', c.name)
               AND (c.name ~ '\\s' OR strpos(ps.headings || ' ' || ps.body, btrim(c.name)) > 0)
               AND NOT EXISTS (SELECT 1 FROM pages mp WHERE mp.id = ps.page_id AND mp.template_scope IS NOT NULL)
               AND NOT EXISTS (SELECT 1 FROM versions fv WHERE fv.page_id = ps.page_id AND fv.number = ps.version AND fv.credential_flagged)
               AND NOT EXISTS (
                 SELECT 1 FROM links l
                  WHERE l.organisation_id = ${viewer.organisationId}
                    AND ((l.from_page_id = ps.page_id AND l.to_page_id = c.tid) OR (l.from_page_id = c.tid AND l.to_page_id = ps.page_id)))
             ORDER BY ps.changed_at DESC, ps.page_id
             LIMIT ${COMMON + 1}
          ) y
          ) x WHERE x.total <= ${COMMON} AND x.rn <= ${MENTIONS}
        ) h
       ORDER BY c.tid, h.rn`)) as unknown as SuggestionRow[];
  });
  return groupSuggestions(rows, limit);
}

/** Names a write's text is tried against, the most recently changed pages first. */
export const WRITE_CANDIDATES = 400;
/** Names held to the `COMMON` rule for one write. */
export const WRITE_NAMES = 60;
/** Names one write may be told could mean more than one page (`unsure`), and the pages it is offered for each. */
export const UNSURE_NAMES = 8;
export const UNSURE_CHOICES = 3;
/** How much of a write's text is read for mentions. */
export const WRITE_TEXT = 100_000;
/** How long a write's mentions may take in all before the write goes on without them: they are feedback, never the write. */
export const WRITE_TIMEOUT_MS = 400;

/** Thrown inside the lookup when its deadline has passed between two statements. */
class OutOfTime extends Error {}
/** Thrown inside the lookup once it has its answer, so its transaction (or savepoint) is rolled back, never kept. */
class LookedUp extends Error {}

const fold = (s: string) => s.replace(/\s+/g, " ").trim().toLowerCase();
/** `fold` in SQL, for a title or alias. */
const foldSql = (name: SQL) => sql`lower(regexp_replace(btrim(${name}), '\\s+', ' ', 'g'))`;

interface CandidateRow {
  id: string;
  title: string;
  space_id: string;
  slug: string;
  visibility: string;
  name: string;
}

/**
 * The known pages a write's text may name without a link (hardening pass H18; lib/links/mentions.ts finds where and
 * writes the link), by Tend's rule and under the writer's access, as `unlinkedMentions` is. Null when looking took
 * longer than `timeoutMs` (`WRITE_TIMEOUT_MS`) in all, one deadline across its statements: the write goes on without
 * them, and its answer says so. It only reads, in a transaction of its own that it always rolls back, so its
 * `statement_timeout` and `enable_seqscan` never outlive it, even as a savepoint inside a dry run's transaction.
 *
 * - **Only what the writer reads, and only what the page's readers read.** Every page tried is a live page of one of
 *   the writer's readable spaces, so a page they cannot read is never a target, a name, a count or a reason to leave
 *   one out. And a link is only ever offered or written where every reader of the page written can read the page it
 *   names (`everyReaderReads`, lib/links/queries.ts, a rename's rule): the page's own space, or one open to the whole
 *   organisation. A page in the writer's personal space, or any other space some of the page's readers cannot open, is
 *   never a target, whether by its title or an alias.
 * - **A name worth linking.** `usableName`'s, read in the database the same way (`MIN_NAME`, `MIN_WORD`), and held by at
 *   most `COMMON` of the writer's readable pages (never counting a credential-flagged version or an unsearchable page,
 *   as Tend does not); never a template (a mold, not what a page means) or a rendition (its doc is the page, H8).
 * - **One page to a name, where the link resolves.** `[[Name]]` resolves in the page's own space first: a name one page
 *   there answers to is that page's; two there could mean either, and is never suggested; a name no page there answers
 *   to is another space's page only when exactly one readable page answers to it. Every readable page that answers to a
 *   name is counted (not only the candidates the text narrowed to), so a second page is never lost to a limit. A name
 *   the page written answers to (its own title or alias) is never its own mention. And the link it would write must
 *   resolve to the page, by the write path's own rule (`resolveTitles`), or the page is no target.
 * - **Unless asked, a name two pages answer to is left out.** With `unsure`, such a name comes back as one target with
 *   `choices` (its `id` is the name's, never a page's): the pages it could mean where its link resolves (the page's
 *   own space where two or more there answer to it, else every space), each a page a link may name by the rules
 *   above, at most `UNSURE_CHOICES`, with whether its title leads to it (two pages with one title: only the one
 *   `resolveTitles` picks; the other is reached by its address). Only where at least two remain, for the writer to
 *   choose; never linked by Library. At most `UNSURE_NAMES`, held to `COMMON` like the rest.
 *
 * The text is narrowed in the database first (each name's phrase against the text's words, in the spaces a link may
 * name), so only names the text may hold come back; lib/links/mentions.ts then finds each exactly, as written.
 */
export async function mentionTargets(
  db: Db,
  viewer: Viewer,
  w: { text: string; spaceId: string; pageId: string | null; title: string | null },
  opts: { timeoutMs?: number; unsure?: boolean } = {},
): Promise<MentionTarget[] | null> {
  const text = w.text.slice(0, WRITE_TEXT);
  if (!/\p{L}/u.test(text)) return [];
  const org = viewer.organisationId;
  // One deadline for the whole lookup: each statement may take only what is left of it.
  const deadline = Date.now() + Math.max(1, Math.floor(opts.timeoutMs ?? WRITE_TIMEOUT_MS));
  let answer: MentionTarget[] | null = [];
  try {
    await db.transaction(async (tx) => {
      const within = async () => {
        const left = Math.ceil(deadline - Date.now());
        if (left < 1) throw new OutOfTime();
        await tx.execute(sql.raw(`SET LOCAL statement_timeout = ${left}`));
      };
      answer = await look(tx, within);
      // It only reads, so it keeps nothing: rolled back, its own transaction (or, inside a dry run's, its savepoint)
      // takes its settings with it, where a released savepoint would leave them on for the rest of the outer one.
      throw new LookedUp();
    });
  } catch (e) {
    if (e instanceof LookedUp) return answer;
    if (e instanceof OutOfTime || driverErrorOf(e)?.code === QUERY_CANCELED) return null;
    throw e;
  }
  return answer;

  async function look(tx: Tx, within: () => Promise<void>): Promise<MentionTarget[]> {
    await within();
    const rows = (await tx.execute(sql`
      WITH doc AS (SELECT to_tsvector('english', ${text}) AS v)
      SELECT t.page_id AS id, t.title, t.space_id, s.slug, s.visibility, btrim(n.name) AS name
        FROM page_search t
        JOIN spaces s ON s.id = t.space_id
        JOIN pages p ON p.id = t.page_id
        CROSS JOIN doc
        CROSS JOIN LATERAL unnest(ARRAY[t.title] || t.aliases) AS n(name)
       WHERE t.organisation_id = ${org} AND NOT t.trashed
         AND t.space_id IN ${readableSpaceIds(viewer)}
         AND t.space_id IN ${spacesEveryReaderReads(org, w.spaceId)}
         AND p.rendition_of IS NULL AND p.template_scope IS NULL
         AND char_length(btrim(n.name)) >= ${MIN_NAME} AND n.name ~ '[[:alpha:]]'
         AND (n.name ~ '\\s' OR char_length(btrim(n.name)) >= ${MIN_WORD})
         AND numnode(phraseto_tsquery('english', n.name)) > 0
         AND doc.v @@ phraseto_tsquery('english', n.name)
       ORDER BY t.changed_at DESC, t.page_id, n.name
       LIMIT ${WRITE_CANDIDATES}`)) as unknown as CandidateRow[];
    const usable = rows.filter((r) => usableName(r.name));
    if (!usable.length) return [];

    // Every readable page each name could mean, in the page's own space and in all, before any limit: the candidates
    // above are only the pages a link may name, and a name is certain only if no other readable page answers to it.
    const folded = [...new Set(usable.map((r) => fold(r.name)))];
    await within();
    const counts = (await tx.execute(sql`
      SELECT ${foldSql(sql`n.name`)} AS folded,
             count(DISTINCT t.page_id) FILTER (WHERE t.space_id = ${w.spaceId})::int AS here,
             count(DISTINCT t.page_id)::int AS total,
             bool_or(t.page_id = ${w.pageId ?? ""}) AS own
        FROM page_search t
        JOIN pages p ON p.id = t.page_id
        CROSS JOIN LATERAL unnest(ARRAY[t.title] || t.aliases) AS n(name)
       WHERE t.organisation_id = ${org} AND NOT t.trashed
         AND t.space_id IN ${readableSpaceIds(viewer)}
         AND p.rendition_of IS NULL AND p.template_scope IS NULL
         AND ${foldSql(sql`n.name`)} = ANY(${sql.param(folded)}::text[])
       GROUP BY 1`)) as unknown as Array<{ folded: string; here: number; total: number; own: boolean }>;
    const meaning = new Map(counts.map((c) => [c.folded, c]));

    const own = w.title ? fold(w.title) : null;
    const chosen = new Map<string, { row: CandidateRow; names: Set<string> }>();
    // A name two or more pages answer to where its link resolves: here (the page's own space), or anywhere.
    const unsure: Array<{ folded: string; name: string; here: boolean }> = [];
    for (const name of folded) {
      const c = meaning.get(name);
      if (!c || c.own || name === own) continue;
      const pages = usable.filter((r) => fold(r.name) === name);
      const pick = c.here === 1 ? pages.find((r) => r.space_id === w.spaceId) : c.here === 0 && c.total === 1 ? pages[0] : undefined;
      if (!pick && opts.unsure && (c.here > 1 || (c.here === 0 && c.total > 1)) && unsure.length < UNSURE_NAMES) unsure.push({ folded: name, name: pages[0]!.name, here: c.here > 1 });
      // The one rule for where a link may lead, whatever the narrowing above let through.
      if (!pick || !everyReaderReads({ id: pick.space_id, visibility: pick.visibility }, w.spaceId)) continue;
      const entry = chosen.get(pick.id) ?? { row: pick, names: new Set<string>() };
      entry.names.add(pages.find((r) => r.id === pick.id)!.name);
      chosen.set(pick.id, entry);
    }
    if (!chosen.size && !unsure.length) return [];

    // Too common: a name more than COMMON readable pages hold is a word, not a page to link. As Tend counts, from the
    // index (never reading every document) and never a credential-flagged version or an unsearchable page.
    const names = [...new Set([...[...chosen.values()].flatMap((c) => [...c.names]), ...unsure.map((u) => u.name)])].slice(0, WRITE_NAMES);
    await within();
    await tx.execute(sql`SET LOCAL enable_seqscan = off`);
    const held = (await tx.execute(sql`
      SELECT n.name, (SELECT count(*)::int FROM (
               SELECT 1 FROM page_search ps
                WHERE ps.document @@ phraseto_tsquery('english', n.name)
                  AND ps.organisation_id = ${org} AND NOT ps.trashed AND ps.unsearchable IS NULL
                  AND ps.space_id IN ${readableSpaceIds(viewer)} AND ps.page_id <> ${w.pageId ?? ""}
                  AND NOT EXISTS (SELECT 1 FROM versions fv WHERE fv.page_id = ps.page_id AND fv.number = ps.version AND fv.credential_flagged)
                LIMIT ${COMMON + 1}) x) AS held
        FROM unnest(${sql.param(names)}::text[]) AS n(name)`)) as unknown as Array<{ name: string; held: number }>;
    const fine = new Set(held.filter((h) => h.held <= COMMON).map((h) => h.name));

    // The link each would write must lead to it, by the write path's own resolution.
    const candidates = [...chosen.values()]
      .map((c) => ({ row: c.row, names: [...c.names].filter((n) => fine.has(n)) }))
      .filter((c) => c.names.length && linkable(c.row.title));
    const asked = unsure.filter((u) => fine.has(u.name));
    const offered = asked.length ? await choicesFor(asked) : new Map<string, CandidateRow[]>();
    await within();
    const resolved = await resolveTitles(tx, org, [...candidates.map((c) => c.row), ...[...offered.values()].flat()].map((r) => ({ spaceId: r.space_id, title: r.title })));
    const leadsTo = (r: CandidateRow) => resolved.get(titleKey(r.space_id, r.title)) === r.id;
    const slugOf = (r: CandidateRow) => (r.space_id === w.spaceId ? null : r.slug);
    const certain: MentionTarget[] = candidates.filter((c) => leadsTo(c.row)).map((c) => ({ id: c.row.id, title: c.row.title, names: c.names, spaceSlug: slugOf(c.row) }));
    const choosing: MentionTarget[] = asked.flatMap((u) => {
      const rows = offered.get(u.folded) ?? [];
      return rows.length < 2 ? [] : [{ id: `name:${u.folded}`, title: u.name, names: [u.name], spaceSlug: null, choices: rows.map((r) => ({ id: r.id, title: r.title, spaceSlug: slugOf(r), byTitle: leadsTo(r) })) }];
    });
    return [...certain, ...choosing];

    /** The pages each unsure name could mean where its link resolves, those a link from the page may name, oldest first. */
    async function choicesFor(asked: Array<{ folded: string; here: boolean }>): Promise<Map<string, CandidateRow[]>> {
      const here = asked.filter((u) => u.here).map((u) => u.folded);
      const anywhere = asked.filter((u) => !u.here).map((u) => u.folded);
      await within();
      const rows = (await tx.execute(sql`
        SELECT id, title, space_id, slug, visibility, name FROM (
          SELECT x.*, row_number() OVER (PARTITION BY x.name ORDER BY x.created_at, x.id) AS n FROM (
            SELECT DISTINCT t.page_id AS id, t.title, t.space_id, s.slug, s.visibility, p.created_at, ${foldSql(sql`n.name`)} AS name
              FROM page_search t
              JOIN spaces s ON s.id = t.space_id
              JOIN pages p ON p.id = t.page_id
              CROSS JOIN LATERAL unnest(ARRAY[t.title] || t.aliases) AS n(name)
             WHERE t.organisation_id = ${org} AND NOT t.trashed
               AND t.space_id IN ${readableSpaceIds(viewer)}
               AND t.space_id IN ${spacesEveryReaderReads(org, w.spaceId)}
               AND p.rendition_of IS NULL AND p.template_scope IS NULL AND t.page_id <> ${w.pageId ?? ""}
               AND ((${foldSql(sql`n.name`)} = ANY(${sql.param(here)}::text[]) AND t.space_id = ${w.spaceId})
                 OR ${foldSql(sql`n.name`)} = ANY(${sql.param(anywhere)}::text[]))) x) y
         WHERE n <= ${UNSURE_CHOICES}`)) as unknown as CandidateRow[];
      const out = new Map<string, CandidateRow[]>();
      for (const r of rows) {
        // The one rule for where a link may lead, as for every target.
        if (!linkable(r.title) || !everyReaderReads({ id: r.space_id, visibility: r.visibility }, w.spaceId)) continue;
        out.set(r.name, [...(out.get(r.name) ?? []), r]);
      }
      return out;
    }
  }
}

/** SQLSTATE 57014: a statement cancelled, here by the write's `statement_timeout`. */
const QUERY_CANCELED = "57014";
