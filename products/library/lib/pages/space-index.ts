import { sql } from "drizzle-orm";
import type { DbOrTx } from "@/lib/db/client";
import type { PageKind, TemplateScope, VersionChannel } from "@/lib/db/schema";
import { isLegacyRef } from "@/lib/ai-sessions/segment";
import { getSpace, type Viewer } from "@/lib/spaces/access";
import { isFolder } from "./folder";
import { docSummary, firstSentence } from "./summary";

/**
 * A space's automatic index and log (build phase release 5, item 2; design §7.1): Karpathy's `index.md` and `log.md`,
 * generated from the space's versions every time they are read and never kept by hand, so no agent is asked to keep an
 * index page current and no run overwrites a person's lines in one. They are views: nothing here writes, and a page a
 * person made to be an index is a page like any other, never touched.
 *
 * - **The index** lists the space's live pages by section, in tree order: each top-level page that holds pages is a
 *   section of its own, and the top-level pages that hold none are one section first. Each page has its one line
 *   (lib/pages/summary.ts: a description property, else its first sentence; no AI). A version flagged for holding a
 *   credential gives no line, to anyone (§16.4).
 * - **The log** lists the space's versions newest first: which page, which version, when, who wrote it (each a person
 *   or an agent), how (on screen, over MCP, an import or a sync), its note and its name. Paged by a keyset cursor.
 *
 * Both are read under the caller's access: a space they cannot read answers null, as one that does not exist does.
 */

/** At most this many pages are indexed in one answer, as `list_pages` lists at most 500. */
export const INDEX_MAX_PAGES = 500;
export const LOG_DEFAULT = 50;
export const LOG_MAX = 200;

export interface IndexPage {
  page_id: string;
  title: string;
  kind: PageKind;
  key: string | null;
  /** How deep under its section: 0 for the section's own pages. */
  depth: number;
  folder: boolean;
  template?: TemplateScope;
  summary: string | null;
  changed_at: string | null;
  version: number | null;
}

export interface IndexSection {
  /** The top-level page the section is, or null for the top-level pages that hold none. */
  page_id: string | null;
  title: string;
  summary: string | null;
  pages: IndexPage[];
}

export interface SpaceIndex {
  sections: IndexSection[];
  pages: number;
  truncated: boolean;
}

interface IndexRow {
  id: string;
  parent_id: string | null;
  title: string;
  kind: PageKind;
  key: string | null;
  template_scope: TemplateScope | null;
  made_as_folder: boolean;
  number: number | null;
  created_at: Date | string | null;
  flagged: boolean | null;
  empty: boolean | null;
  head: string | null;
  text: string | null;
}

const isoOf = (d: Date | string | null) => (d ? new Date(d).toISOString() : null);

export async function spaceIndex(db: DbOrTx, viewer: Viewer, spaceId: string): Promise<SpaceIndex | null> {
  if (!(await getSpace(db, viewer, { id: spaceId }))) return null;
  const rows = (await db.execute(sql`
    SELECT p.id, p.parent_id, p.title, p.kind, p.key, p.template_scope, p.made_as_folder,
           v.number, v.created_at, v.credential_flagged AS flagged,
           v.blob_hash IS NULL AND coalesce(octet_length(v.markdown), 0) = 0 AS empty,
           left(v.markdown, 6000) AS head,
           CASE WHEN p.kind <> 'doc' THEN left(ps.body, 2000) END AS text
      FROM pages p
      LEFT JOIN LATERAL (SELECT number, created_at, credential_flagged, markdown, blob_hash FROM versions WHERE page_id = p.id ORDER BY number DESC LIMIT 1) v ON true
      LEFT JOIN page_search ps ON ps.page_id = p.id
     WHERE p.organisation_id = ${viewer.organisationId} AND p.space_id = ${spaceId} AND p.trashed_at IS NULL
     ORDER BY p.sort_key COLLATE "C", p.id`)) as unknown as IndexRow[];

  const children = new Map<string | null, IndexRow[]>();
  for (const r of rows) children.set(r.parent_id, [...(children.get(r.parent_id) ?? []), r]);
  const summaryOf = (r: IndexRow) => (r.flagged ? null : r.kind === "doc" ? (r.head ? docSummary(r.head) : null) : r.text ? firstSentence(r.text) : null);
  const page = (r: IndexRow, depth: number): IndexPage => ({
    page_id: r.id,
    title: r.title,
    kind: r.kind,
    key: r.key,
    depth,
    folder: isFolder({ kind: r.kind, empty: r.empty ?? true, live: false, holdsPages: children.has(r.id), madeAsFolder: r.made_as_folder }),
    ...(r.template_scope ? { template: r.template_scope } : {}),
    summary: summaryOf(r),
    changed_at: isoOf(r.created_at),
    version: r.number,
  });

  let listed = 0;
  const under = (parentId: string, depth: number, into: IndexPage[]) => {
    for (const r of children.get(parentId) ?? []) {
      if (listed >= INDEX_MAX_PAGES) return;
      into.push(page(r, depth));
      listed++;
      under(r.id, depth + 1, into);
    }
  };
  const top = children.get(null) ?? [];
  const loose: IndexSection = { page_id: null, title: "Top level", summary: null, pages: [] };
  const sections: IndexSection[] = [loose];
  for (const r of top) {
    if (listed >= INDEX_MAX_PAGES) break;
    if (!children.has(r.id)) {
      loose.pages.push(page(r, 0));
      listed++;
      continue;
    }
    const section: IndexSection = { page_id: r.id, title: r.title, summary: summaryOf(r), pages: [] };
    listed++;
    under(r.id, 0, section.pages);
    sections.push(section);
  }
  return { sections: loose.pages.length ? sections : sections.slice(1), pages: rows.length, truncated: listed < rows.length };
}

export interface LogEntry {
  at: string;
  page_id: string;
  title: string;
  version: number;
  /** Who wrote it: each a person or an agent here, or a git author an import named who is nobody here. */
  by: Array<{ name: string; kind: "person" | "agent" | "imported" }>;
  /** How it was written: on screen (`editor`), over MCP (`mcp`, an AI's), an import, a sync, a restore, a rename's link rewrite, a render. */
  channel: VersionChannel;
  ai: boolean;
  session_id: string | null;
  note: string | null;
  name: string | null;
  /** The page's first version: it was made here. */
  made: boolean;
}

export interface SpaceLog {
  entries: LogEntry[];
  /** Give it back as `before` for the entries older than these; null at the end. */
  next: string | null;
}

interface LogRow {
  id: string;
  page_id: string;
  title: string;
  number: number;
  at: string;
  at_text: string;
  channel: VersionChannel;
  note: string | null;
  name: string | null;
  author_ids: string[];
  mcp_session_id: string | null;
  imported_author: string | null;
}

/** A log cursor: the last entry's time, to the microsecond, and its version's id. */
const encode = (r: { at_text: string; id: string }) => Buffer.from(JSON.stringify([r.at_text, r.id])).toString("base64url");
function decode(raw: string): { at: string; id: string } | null {
  try {
    const v: unknown = JSON.parse(Buffer.from(raw, "base64url").toString("utf8"));
    return Array.isArray(v) && typeof v[0] === "string" && typeof v[1] === "string" && !Number.isNaN(Date.parse(v[0])) ? { at: v[0], id: v[1] } : null;
  } catch {
    return null;
  }
}

/** The space's log, newest first; null for a space the viewer cannot read, "invalid" for a cursor this did not give. */
export async function spaceLog(db: DbOrTx, viewer: Viewer, spaceId: string, opts: { limit?: number; before?: string | null } = {}): Promise<SpaceLog | null | "invalid"> {
  if (!(await getSpace(db, viewer, { id: spaceId }))) return null;
  const limit = Math.min(Math.max(opts.limit ?? LOG_DEFAULT, 1), LOG_MAX);
  const before = opts.before ? decode(opts.before) : null;
  if (opts.before && !before) return "invalid";
  const rows = (await db.execute(sql`
    SELECT v.id, v.page_id, p.title, v.number, v.created_at AS at, v.created_at::text AS at_text, v.channel, v.note, v.name,
           v.author_ids, v.mcp_session_id, v.imported_author
      FROM versions v
      JOIN pages p ON p.id = v.page_id
     WHERE v.organisation_id = ${viewer.organisationId} AND p.space_id = ${spaceId} AND p.trashed_at IS NULL
       ${before ? sql`AND (v.created_at, v.id) < (${before.at}::timestamptz, ${before.id})` : sql``}
     ORDER BY v.created_at DESC, v.id DESC
     LIMIT ${limit + 1}`)) as unknown as LogRow[];
  const shown = rows.slice(0, limit);
  const ids = [...new Set(shown.flatMap((r) => r.author_ids))];
  const people = new Map(
    ids.length
      ? (
          (await db.execute(sql`SELECT id, name, kind FROM users WHERE organisation_id = ${viewer.organisationId} AND id = ANY(${sql.param(ids)}::text[])`)) as unknown as Array<{
            id: string;
            name: string;
            kind: "person" | "agent";
          }>
        ).map((u) => [u.id, u])
      : [],
  );
  return {
    entries: shown.map((r) => ({
      at: new Date(r.at).toISOString(),
      page_id: r.page_id,
      title: r.title,
      version: r.number,
      by: [
        ...r.author_ids.flatMap((id) => {
          const u = people.get(id);
          return u ? [{ name: u.name, kind: u.kind }] : [];
        }),
        ...(r.imported_author ? [{ name: r.imported_author, kind: "imported" as const }] : []),
      ],
      channel: r.channel,
      ai: r.channel === "mcp",
      // A session revert_ai_session takes; a key's older writes are grouped by History instead (lib/ai-sessions/segment.ts).
      session_id: r.channel === "mcp" && r.mcp_session_id && !isLegacyRef(r.mcp_session_id) ? r.mcp_session_id : null,
      note: r.note,
      name: r.name,
      made: r.number === 1,
    })),
    next: rows.length > limit ? encode(shown[shown.length - 1]!) : null,
  };
}
