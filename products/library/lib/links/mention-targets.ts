/**
 * Found from the search index rather than by reading pages. A page the writer cannot read is never a
 * target, a name or a count.
 */
import { sql, type SQL } from "drizzle-orm";
import { driverErrorOf } from "@codefox/shared/http/action.ts";
import type { Db, Tx } from "@/lib/db/client";
import type { MentionTarget } from "@/lib/links/mentions";
import { linkable } from "@/lib/links/parse";
import { everyReaderReads, readableSpaceIds, spacesEveryReaderReads } from "@/lib/links/queries";
import { key as titleKey, resolveTitles } from "@/lib/links/write";
import type { Viewer } from "@/lib/spaces/access";

/** A name held by more readable pages than this is a common word or phrase, not a title worth linking. */
const COMMON = 25;
/** A name shorter than this is skipped; a one-word name must reach `MIN_WORD`. */
const MIN_NAME = 4;
const MIN_WORD = 5;

function usableName(name: string): boolean {
  const t = name.trim();
  if (t.length < MIN_NAME || !/\p{L}/u.test(t)) return false;
  return /\s/.test(t) || t.length >= MIN_WORD;
}

const WRITE_CANDIDATES = 400;
/** Names held to the `COMMON` rule for one write. */
const WRITE_NAMES = 60;
/** Names one write may be told could mean more than one page (`unsure`), and the pages it is offered for each. */
const UNSURE_NAMES = 8;
const UNSURE_CHOICES = 3;
/** How much of a write's text is read for mentions. */
const WRITE_TEXT = 100_000;
/** How long a write's mentions may take in all before the write goes on without them: they are feedback, never the write. */
const WRITE_TIMEOUT_MS = 400;

/** Thrown inside the lookup when its deadline has passed between two statements. */
class OutOfTime extends Error {}
class LookedUp extends Error {}

const fold = (s: string) => s.replace(/\s+/g, " ").trim().toLowerCase();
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
 * The known pages a write's text may name without a link. Null when looking took longer than `timeoutMs`
 * in all; the write goes on without them. It reads in a transaction it always rolls back, so its
 * `statement_timeout` and `enable_seqscan` never outlive it.
 * - Only pages the writer reads, and only where every reader of the page written can read them too
 * (`everyReaderReads`), whether by title or alias.
 * - A name must be worth linking (`usableName`), held by at most `COMMON` of the writer's readable pages.
 * Never a template or a rendition.
 * - A name must mean one page: the page's own space first, else exactly one readable page anywhere. Every
 * readable page that answers to it is counted, so a second is never lost to a limit. The link it would
 * write must resolve to the page by `resolveTitles`.
 * - With `unsure`, a name two or more pages answer to comes back with `choices` (its `id` is the name's,
 * never a page's), for the writer to choose; Library never links it.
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

    // Too common: a name more than COMMON readable pages hold is a word, not a page to link. From the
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
