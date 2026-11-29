import { sql, type SQL } from "drizzle-orm";
import type { DbOrTx } from "@/lib/db/client";
import type { PageKind, TemplateScope } from "@/lib/db/schema";
import { frontmatterRows } from "@/lib/editor/extensions";
import { parseDoc } from "@/lib/links/parse";
import { unresolvedLinks } from "@/lib/links/queries";
import { getSpace, listSpaces, type Viewer } from "@/lib/spaces/access";
import { DEFAULT_STALE_DAYS } from "@/lib/spaces/types";
import { isFolder } from "./folder";
import { INSTRUCTIONS_KEY } from "./instructions";

/**
 * `lint` for one space, with no AI (build phase release 5, item 6; Karpathy's lint, design §7.4): what a person or an
 * agent keeping the space should tidy, each check plain facts the links table and the versions already hold.
 *
 * - **Orphans**: pages nothing links to and that link to nothing, a folder, a template and the space's instructions
 *   page left out (each is found by what it is, not by links).
 * - **Unresolved links**: links written here to pages that do not exist yet, or are in the trash (§7.3).
 * - **Stale pages**: unchanged for longer than the space's type allows (`stale_after_days`, 0062; a personal space
 *   takes the default), unless a `reviewed` property dates a later look.
 * - **Duplicate names**: two pages here answering to one name, as a title, an old title kept as an alias, or an
 *   `aliases` property, so a `[[Name]]` cannot tell them apart.
 * - **No sources**: a page asked for sources, by a `sources` property of its own (a starter template's copy has one)
 *   or by its `type` property naming the type of a template that has one, whose `sources` is empty.
 * - **Supersedes**: chains of `supersedes` links that fork (a page superseded by two) or loop.
 * - **Renditions** (H8, lib/pages/renditions.ts): a file marked a rendition of a live doc here is that document in another
 *   format, which the doc carries: it is never an orphan, a stale page or a duplicate name of its own.
 * - **Backlinks changed**: pages that a page linking to them changed after, so they may be behind it. A link to a page's
 *   sources, or one superseding it, is left out (a page is meant to change after what it cites), as are a rename's
 *   rewrite of a link, a change the brain's gardener made (upkeep, such as a mention it made a link: never news, but a
 *   correction it wrote, which its run records with its version, is), and a change made in the same AI session as the
 *   page's own, which saw both.
 *
 * **The permission rule (§7.5).** Only pages the caller can read are counted or named: the space must be one they read,
 * and a link counts only where both its ends are pages they read, so a page linked only from a space they cannot open
 * is an orphan to them, and nothing about that space shows. A version flagged for holding a credential has its
 * properties read by nobody here (§16.4): its page is left out of the property checks.
 */

export const LINT_CHECKS = ["orphans", "unresolved_links", "stale", "duplicate_names", "no_sources", "supersedes", "backlinks_changed"] as const;
export type LintCheck = (typeof LINT_CHECKS)[number];
export const LINT_LIMIT = 50;
export const LINT_MAX = 200;

/** The typed links a page is meant to change after: what it cites, and what supersedes it. */
const NOT_A_BACKLINK = ["sources", "source", "supersedes"];

export interface LintPage {
  page_id: string;
  title: string;
  kind: PageKind;
  space: string;
}

export interface Lint {
  stale_after_days: number;
  counts: Record<LintCheck, number>;
  orphans: Array<LintPage & { changed_at: string | null }>;
  unresolved_links: Array<{ title: string; space: string; from: LintPage[] }>;
  stale: Array<LintPage & { changed_at: string | null; reviewed: string | null }>;
  duplicate_names: Array<{ name: string; pages: Array<LintPage & { as: "title" | "alias" }> }>;
  no_sources: Array<LintPage & { asked_by: "property" | "type"; type: string | null }>;
  supersedes: Array<{ problem: "fork" | "loop"; pages: LintPage[] }>;
  backlinks_changed: Array<LintPage & { changed_at: string | null; linked_from: Array<LintPage & { changed_at: string }> }>;
  truncated: boolean;
}

interface PageRow {
  id: string;
  title: string;
  kind: PageKind;
  key: string | null;
  template_scope: TemplateScope | null;
  made_as_folder: boolean;
  aliases: string[];
  holds: boolean;
  created_at: Date | string | null;
  flagged: boolean | null;
  empty: boolean | null;
  session: string | null;
  head: string | null;
  rendition_of: string | null;
}

interface LinkRow {
  from_page_id: string;
  to_page_id: string;
  link_type: string | null;
  from_at: Date | string;
  from_channel: string;
  from_session: string | null;
  /** The linking version's id: a gardener's correction is named by it in its run's items. */
  from_version_id: string;
  /** The linking version is a person's acceptance of one of the gardener's link proposals, in its own words (`linkProposal`). */
  from_link_proposal: boolean;
  from_space: string;
  to_space: string;
}

const FRONTMATTER = /^---\r?\n[\s\S]*?\r?\n(?:---|\.\.\.)\s*(?:\r?\n|$)/;
const iso = (d: Date | string | null) => (d ? new Date(d).toISOString() : null);
const nameOf = (s: string) => s.replace(/\s+/g, " ").trim().toLowerCase();

/**
 * Whether the version `v` is a person's acceptance of one of the gardener's link proposals, in its own words: a
 * proposal keyed `garden:related:` (a link by meaning) or `garden:link:` (a certain link fix where AI only suggests,
 * lib/brain/garden/run.ts `writeFix`), never a catch-up's correction, and no change of it settled with the reviewer's
 * own text (lib/proposals/accept.ts, resolution `edit`). An accepted version carries no session; its proposal does.
 */
const linkProposal = (v: SQL) => sql`(${v}.channel = 'proposal'
  AND EXISTS (SELECT 1 FROM proposal_changes pc JOIN proposals pr ON pr.id = pc.proposal_id
               WHERE pr.page_id = ${v}.page_id AND pc.applied_version = ${v}.number
                 AND (pr.idempotency_key LIKE 'garden:related:%' OR pr.idempotency_key LIKE 'garden:link:%'))
  AND NOT EXISTS (SELECT 1 FROM proposal_changes pc JOIN proposals pr ON pr.id = pc.proposal_id
                   WHERE pr.page_id = ${v}.page_id AND pc.applied_version = ${v}.number AND pc.resolution = 'edit'))`;

/** A doc's frontmatter as rows keyed by lower-cased name; empty without one. */
export function properties(markdown: string | null): Map<string, string> {
  const head = markdown ? FRONTMATTER.exec(markdown) : null;
  return new Map(head ? frontmatterRows(head[0]).map((r) => [r.key.trim().toLowerCase(), r.value.trim()] as const) : []);
}

/** A list property's values (`[a, b]`, or one per line), each without quotes or a link's brackets. */
export function listValues(value: string | undefined): string[] {
  if (!value) return [];
  return value
    .replace(/^\[(?!\[)|(?<!\])\]$/g, "")
    .split(/,(?![^[]*\]\])/)
    .map((v) => v.trim().replace(/^(["'])(.*)\1$/, "$2").replace(/^\[\[(.*)\]\]$/, "$1").replace(/\|.*$/, "").trim())
    .filter(Boolean);
}

/** Chains of `supersedes` links (newer to older) that fork, a page superseded by two, or loop. Pure. */
export function supersedesProblems(edges: Array<{ from: string; to: string }>): Array<{ problem: "fork" | "loop"; pages: string[] }> {
  const out: Array<{ problem: "fork" | "loop"; pages: string[] }> = [];
  const by = new Map<string, Set<string>>();
  const next = new Map<string, Set<string>>();
  for (const e of edges) {
    if (e.from === e.to) continue;
    by.set(e.to, new Set([...(by.get(e.to) ?? []), e.from]));
    next.set(e.from, new Set([...(next.get(e.from) ?? []), e.to]));
  }
  for (const [older, newer] of by) if (newer.size > 1) out.push({ problem: "fork", pages: [older, ...[...newer].sort()] });
  // Loops: the strongly connected parts of more than one page (Tarjan's walk, iterative).
  let index = 0;
  const order = new Map<string, number>();
  const low = new Map<string, number>();
  const stack: string[] = [];
  const on = new Set<string>();
  for (const start of [...next.keys()].sort()) {
    if (order.has(start)) continue;
    const work: Array<{ node: string; it: Iterator<string> }> = [];
    const visit = (node: string) => {
      order.set(node, index);
      low.set(node, index++);
      stack.push(node);
      on.add(node);
      work.push({ node, it: [...(next.get(node) ?? [])].sort()[Symbol.iterator]() });
    };
    visit(start);
    while (work.length) {
      const top = work[work.length - 1]!;
      const step = top.it.next();
      if (!step.done) {
        const w = step.value;
        if (!order.has(w)) visit(w);
        else if (on.has(w)) low.set(top.node, Math.min(low.get(top.node)!, order.get(w)!));
        continue;
      }
      work.pop();
      if (work.length) low.set(work[work.length - 1]!.node, Math.min(low.get(work[work.length - 1]!.node)!, low.get(top.node)!));
      if (low.get(top.node) === order.get(top.node)) {
        const part: string[] = [];
        let w: string;
        do {
          w = stack.pop()!;
          on.delete(w);
          part.push(w);
        } while (w !== top.node);
        if (part.length > 1) out.push({ problem: "loop", pages: part.sort() });
      }
    }
  }
  return out;
}

export async function lintSpace(db: DbOrTx, viewer: Viewer, spaceId: string, opts: { limit?: number; staleDays?: number; now?: Date } = {}): Promise<Lint | null> {
  const space = await getSpace(db, viewer, { id: spaceId });
  if (!space) return null;
  const limit = Math.min(Math.max(opts.limit ?? LINT_LIMIT, 1), LINT_MAX);
  const staleDays = opts.staleDays ?? space.type?.staleAfterDays ?? DEFAULT_STALE_DAYS;
  const now = opts.now ?? new Date();
  const org = viewer.organisationId;
  const spaces = await listSpaces(db, viewer);
  const readable = spaces.map((s) => s.id);
  const spaceSlug = new Map(spaces.map((s) => [s.id, s.slug]));

  const [rows, links, chains, templates, unresolved] = await Promise.all([
    db.execute(sql`
      SELECT p.id, p.title, p.kind, p.key, p.template_scope, p.made_as_folder, p.aliases, p.rendition_of,
             EXISTS (SELECT 1 FROM pages c WHERE c.parent_id = p.id AND c.trashed_at IS NULL) AS holds,
             v.created_at, v.credential_flagged AS flagged, v.mcp_session_id AS session,
             v.blob_hash IS NULL AND coalesce(octet_length(v.markdown), 0) = 0 AS empty,
             CASE WHEN v.markdown LIKE '---%' THEN left(v.markdown, 8000) END AS head
        FROM pages p
        LEFT JOIN LATERAL (SELECT created_at, credential_flagged, mcp_session_id, markdown, blob_hash FROM versions WHERE page_id = p.id ORDER BY number DESC LIMIT 1) v ON true
       WHERE p.organisation_id = ${org} AND p.space_id = ${spaceId} AND p.trashed_at IS NULL
       ORDER BY p.sort_key COLLATE "C", p.id`) as unknown as Promise<PageRow[]>,
    db.execute(sql`
      SELECT l.from_page_id, l.to_page_id, l.link_type, fv.id AS from_version_id, fv.created_at AS from_at, fv.channel AS from_channel, fv.mcp_session_id AS from_session,
             ${linkProposal(sql`fv`)} AS from_link_proposal,
             fp.space_id AS from_space, tp.space_id AS to_space
        FROM links l
        JOIN pages fp ON fp.id = l.from_page_id
        JOIN pages tp ON tp.id = l.to_page_id
        JOIN versions fv ON fv.page_id = l.from_page_id AND fv.number = l.from_version
       WHERE l.organisation_id = ${org} AND l.from_page_id <> l.to_page_id
         AND fp.trashed_at IS NULL AND tp.trashed_at IS NULL
         AND fp.space_id = ANY(${sql.param(readable)}::text[]) AND tp.space_id = ANY(${sql.param(readable)}::text[])
         AND (fp.space_id = ${spaceId} OR tp.space_id = ${spaceId})`) as unknown as Promise<LinkRow[]>,
    db.execute(sql`
      SELECT DISTINCT l.from_page_id AS "from", l.to_page_id AS "to"
        FROM links l
        JOIN pages fp ON fp.id = l.from_page_id
        JOIN pages tp ON tp.id = l.to_page_id
       WHERE l.organisation_id = ${org} AND lower(l.link_type) = 'supersedes'
         AND fp.trashed_at IS NULL AND tp.trashed_at IS NULL
         AND fp.space_id = ANY(${sql.param(readable)}::text[]) AND tp.space_id = ANY(${sql.param(readable)}::text[])`) as unknown as Promise<Array<{ from: string; to: string }>>,
    // The templates the caller reads that ask for sources, by their type: the organisation's, and this space's own.
    db.execute(sql`
      SELECT left(v.markdown, 8000) AS head
        FROM pages p
        JOIN LATERAL (SELECT markdown, credential_flagged FROM versions WHERE page_id = p.id ORDER BY number DESC LIMIT 1) v ON true
       WHERE p.organisation_id = ${org} AND p.trashed_at IS NULL AND NOT v.credential_flagged AND v.markdown LIKE '---%'
         AND ((p.template_scope = 'organisation' AND p.space_id = ANY(${sql.param(readable)}::text[])) OR (p.template_scope = 'space' AND p.space_id = ${spaceId}))`) as unknown as Promise<Array<{ head: string }>>,
    unresolvedLinks(db, viewer, spaceId),
  ]);

  const here = new Map(rows.map((r) => [r.id, r]));
  const props = new Map(rows.map((r) => [r.id, r.flagged ? new Map<string, string>() : properties(r.head)]));
  const out = (r: Pick<PageRow, "id" | "title" | "kind">): LintPage => ({ page_id: r.id, title: r.title, kind: r.kind, space: space.slug });
  const folder = (r: PageRow) => isFolder({ kind: r.kind, empty: r.empty ?? true, live: false, holdsPages: r.holds, madeAsFolder: r.made_as_folder });
  // A rendition of a live doc here is carried by it (H8).
  const carried = (r: PageRow) => !!r.rendition_of && here.get(r.rendition_of)?.kind === "doc";
  const checked = rows.filter((r) => !r.template_scope && !folder(r) && !carried(r));

  // Titles of pages elsewhere that a supersedes problem names, read only for pages the caller reads.
  const elsewhere = new Map<string, LintPage>();
  const nameElsewhere = async (ids: string[]) => {
    const wanted = ids.filter((id) => !here.has(id) && !elsewhere.has(id));
    if (!wanted.length) return;
    const found = (await db.execute(sql`
      SELECT id, title, kind, space_id FROM pages WHERE organisation_id = ${org} AND id = ANY(${sql.param(wanted)}::text[]) AND space_id = ANY(${sql.param(readable)}::text[])`)) as unknown as Array<{
      id: string;
      title: string;
      kind: PageKind;
      space_id: string;
    }>;
    for (const f of found) elsewhere.set(f.id, { page_id: f.id, title: f.title, kind: f.kind, space: spaceSlug.get(f.space_id) ?? "" });
  };

  // Orphans.
  const linked = new Set<string>();
  for (const l of links) {
    linked.add(l.from_page_id);
    linked.add(l.to_page_id);
  }
  const orphans = checked.filter((r) => !linked.has(r.id) && r.key !== INSTRUCTIONS_KEY).map((r) => ({ ...out(r), changed_at: iso(r.created_at) }));

  // Stale pages.
  const cutoff = now.getTime() - staleDays * 86_400_000;
  const reviewedOf = (id: string) => {
    const v = props.get(id)?.get("reviewed");
    const t = v ? Date.parse(v.replace(/^(["'])(.*)\1$/, "$2")) : NaN;
    return Number.isNaN(t) ? null : new Date(t);
  };
  const stale = checked
    .filter((r) => r.created_at && new Date(r.created_at).getTime() < cutoff && !((reviewedOf(r.id)?.getTime() ?? 0) >= cutoff))
    .map((r) => ({ ...out(r), changed_at: iso(r.created_at), reviewed: reviewedOf(r.id)?.toISOString().slice(0, 10) ?? null }));

  // Duplicate names.
  const names = new Map<string, Map<string, "title" | "alias">>();
  const answer = (name: string, id: string, as: "title" | "alias") => {
    const n = nameOf(name);
    if (!n) return;
    const m = names.get(n) ?? new Map<string, "title" | "alias">();
    if (m.get(id) !== "title") m.set(id, as);
    names.set(n, m);
  };
  for (const r of rows) {
    if (r.template_scope || carried(r)) continue;
    answer(r.title, r.id, "title");
    for (const a of [...r.aliases, ...listValues(props.get(r.id)?.get("aliases"))]) if (nameOf(a) !== nameOf(r.title)) answer(a, r.id, "alias");
  }
  const duplicates = [...names]
    .filter(([, m]) => m.size > 1)
    .map(([name, m]) => ({ name, pages: [...m].map(([id, as]) => ({ ...out(here.get(id)!), as })) }))
    .sort((a, b) => a.name.localeCompare(b.name));

  // No sources.
  const askingTypes = new Set(templates.map((t) => properties(t.head)).filter((p) => p.has("sources") && p.get("type")).map((p) => nameOf(p.get("type")!)));
  const noSources = checked.flatMap((r) => {
    const p = props.get(r.id)!;
    const type = p.get("type") ? nameOf(p.get("type")!) : null;
    const asked = p.has("sources") ? ("property" as const) : type && askingTypes.has(type) ? ("type" as const) : null;
    if (!asked || listValues(p.get("sources")).length) return [];
    return [{ ...out(r), asked_by: asked, type: p.get("type") ?? null }];
  });

  // Supersedes chains that touch this space.
  const problems = supersedesProblems(chains).filter((p) => p.pages.some((id) => here.has(id)));
  await nameElsewhere(problems.flatMap((p) => p.pages));
  const supersedes = problems.map((p) => ({ problem: p.problem, pages: p.pages.flatMap((id) => (here.has(id) ? [out(here.get(id)!)] : elsewhere.has(id) ? [elsewhere.get(id)!] : [])) }));

  // Backlinks changed after the page did. Upkeep says nothing new about the page a link points at: a version the
  // gardener's own run wrote (lib/brain/garden), but for a correction its run names by version, and one a person
  // accepted from its link proposals (`linkProposal`).
  // Upkeep is never a mask: where the linking page's newest version is upkeep, the page's own newest change before it
  // counts instead, when it already linked the page; a link the upkeep itself added is no news.
  const sessions = [...new Set(links.map((l) => l.from_session).filter((x): x is string => !!x?.startsWith("brn_")))];
  const upkeep = new Set(
    sessions.length
      ? ((await db.execute(sql`SELECT id FROM brain_runs WHERE organisation_id = ${org} AND capability = 'garden' AND id = ANY(${sql.param(sessions)}::text[])`)) as unknown as Array<{ id: string }>).map((r) => r.id)
      : [],
  );
  const corrections = new Set(
    upkeep.size
      ? ((await db.execute(sql`SELECT version_id FROM brain_items WHERE organisation_id = ${org} AND run_id = ANY(${sql.param([...upkeep])}::text[]) AND version_id IS NOT NULL`)) as unknown as Array<{ version_id: string }>).map((r) => r.version_id)
      : [],
  );
  const isUpkeep = (l: LinkRow) => (!!l.from_session && upkeep.has(l.from_session) && !corrections.has(l.from_version_id)) || l.from_link_proposal;
  const tended = [...new Set(links.filter(isUpkeep).map((l) => l.from_page_id))];
  const own = new Map(
    (tended.length
      ? ((await db.execute(sql`
          SELECT DISTINCT ON (v.page_id) v.page_id, v.created_at, v.markdown
            FROM versions v
           WHERE v.page_id = ANY(${sql.param(tended)}::text[])
             AND NOT (v.mcp_session_id IS NOT NULL AND EXISTS (SELECT 1 FROM brain_runs r WHERE r.id = v.mcp_session_id AND r.organisation_id = ${org} AND r.capability = 'garden')
                      AND NOT EXISTS (SELECT 1 FROM brain_items i WHERE i.run_id = v.mcp_session_id AND i.version_id = v.id))
             AND NOT ${linkProposal(sql`v`)}
           ORDER BY v.page_id, v.number DESC`)) as unknown as Array<{ page_id: string; created_at: Date | string; markdown: string | null }>)
      : []
    ).map((v) => [v.page_id, v]),
  );
  const linkedIn = new Map<string, ReturnType<typeof parseDoc>["links"] | null>();
  /** Whether the page's own newest change (`own`) already linked `to`; a text kept as a blob is read as linking it. */
  const alreadyLinked = (fromId: string, to: PageRow) => {
    const v = own.get(fromId)!;
    if (!linkedIn.has(fromId)) linkedIn.set(fromId, v.markdown !== null ? parseDoc(v.markdown).links : null);
    const found = linkedIn.get(fromId);
    if (!found) return true;
    const names = new Set([to.title, ...to.aliases].map(nameOf));
    return found.some((k) => k.pageId === to.id || (k.title !== null && names.has(nameOf(k.title))));
  };
  const behind = new Map<string, Map<string, Date>>();
  for (const l of links) {
    const page = here.get(l.to_page_id);
    if (!page || page.template_scope || folder(page) || !page.created_at) continue;
    if (l.link_type && NOT_A_BACKLINK.includes(l.link_type.toLowerCase())) continue;
    if (l.from_channel === "rename" || l.from_channel === "render") continue;
    let at = new Date(l.from_at);
    if (isUpkeep(l)) {
      if (!own.has(l.from_page_id) || !alreadyLinked(l.from_page_id, page)) continue;
      at = new Date(own.get(l.from_page_id)!.created_at);
    }
    if (at.getTime() <= new Date(page.created_at).getTime()) continue;
    if (page.session && l.from_session === page.session) continue;
    if ((reviewedOf(page.id)?.getTime() ?? 0) >= at.getTime()) continue;
    const m = behind.get(page.id) ?? new Map<string, Date>();
    m.set(l.from_page_id, at);
    behind.set(page.id, m);
  }
  await nameElsewhere([...behind.values()].flatMap((m) => [...m.keys()]));
  const backlinksChanged = [...behind].map(([id, from]) => ({
    ...out(here.get(id)!),
    changed_at: iso(here.get(id)!.created_at),
    linked_from: [...from]
      .flatMap(([fromId, at]) => {
        const p = here.has(fromId) ? out(here.get(fromId)!) : elsewhere.get(fromId);
        return p ? [{ ...p, changed_at: at.toISOString() }] : [];
      })
      .sort((a, b) => b.changed_at.localeCompare(a.changed_at)),
  }));

  const unresolvedOut = (unresolved ?? []).map((u) => ({
    title: u.title,
    space: u.space.slug,
    from: u.from.map((f) => ({ page_id: f.page.id, title: f.page.title, kind: f.page.kind, space: f.page.space.slug })).filter((f, i, all) => all.findIndex((x) => x.page_id === f.page_id) === i),
  }));

  const all = { orphans, unresolved_links: unresolvedOut, stale, duplicate_names: duplicates, no_sources: noSources, supersedes, backlinks_changed: backlinksChanged };
  const counts = Object.fromEntries(LINT_CHECKS.map((c) => [c, all[c].length])) as Record<LintCheck, number>;
  return {
    stale_after_days: staleDays,
    counts,
    orphans: orphans.slice(0, limit),
    unresolved_links: unresolvedOut.slice(0, limit),
    stale: stale.slice(0, limit),
    duplicate_names: duplicates.slice(0, limit),
    no_sources: noSources.slice(0, limit),
    supersedes: supersedes.slice(0, limit),
    backlinks_changed: backlinksChanged.slice(0, limit),
    truncated: LINT_CHECKS.some((c) => counts[c] > limit),
  };
}
