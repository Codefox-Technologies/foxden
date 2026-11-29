/**
 * One page per document (H8, 0078): a file page marked a rendition of a doc (`pages.rendition_of`) is that document in
 * another format, its PDF or its Word copy. The doc is the page: search answers it once and names its renditions
 * (lib/search/query.ts), lint and the graph do not count a rendition as a page of its own, and the two pages name each
 * other. The rule an importer pairs by is lib/import/renditions.ts.
 *
 * - **Marked only on request.** An importer marks the pages it makes; on pages already here, only a person or an agent
 *   with the edit right marks one (`mark_rendition`), each mark audited (`page.rendition`) with its AI session, so
 *   reverting the session takes it off again (`revertSessionRenditions`). Nothing is marked by upgrading.
 * - **The same readers.** A file is marked only as a rendition of a live doc in its own space, so whoever reads one
 *   reads the other. Every read still checks both pages against the reader: a rendition whose doc the reader cannot
 *   open (moved since, trashed) is a page of its own to them, and a doc never names a rendition they cannot open.
 */
import { and, asc, desc, eq, sql } from "drizzle-orm";
import { spaceRightIncludes } from "@codefox/shared/access";
import type { Db, DbOrTx, Tx } from "@/lib/db/client";
import { audit, pages, type ClientMeta, type PageKind } from "@/lib/db/schema";
import { newId } from "@/lib/ids";
import { formatOf, pairRenditions, type RenditionCandidate, type RenditionFolder, type RenditionPlace } from "@/lib/import/renditions";
import { readableSpaceIds } from "@/lib/links/queries";
import { getSpace, type Viewer } from "@/lib/spaces/access";
import { isFolder } from "./folder";
import { getPage } from "./queries";

/** A rendition as a doc names it: its page, its title and its format (PDF, Word), from its file's name. */
export interface RenditionRef {
  id: string;
  title: string;
  format: string | null;
}

/** A file's format by its latest version's file name, else its title. */
const formatFrom = (fileName: string | null, title: string) => formatOf(fileName) ?? formatOf(title);

/**
 * The live renditions the viewer reads of each of these docs (pages the caller already reads), by doc id, in title
 * order. `withoutFlagged` leaves out a rendition whose latest version is credential-flagged, as an agent's search does.
 */
export async function renditionsOf(db: DbOrTx, viewer: Viewer, docIds: string[], opts: { withoutFlagged?: boolean } = {}): Promise<Map<string, RenditionRef[]>> {
  const out = new Map<string, RenditionRef[]>();
  if (!docIds.length) return out;
  const rows = (await db.execute(sql`
    SELECT p.id, p.title, p.rendition_of, v.file_name
      FROM pages p
      LEFT JOIN LATERAL (SELECT file_name, credential_flagged FROM versions WHERE page_id = p.id ORDER BY number DESC LIMIT 1) v ON true
     WHERE p.organisation_id = ${viewer.organisationId} AND p.rendition_of = ANY(${sql.param([...new Set(docIds)])}::text[])
       AND p.trashed_at IS NULL AND p.space_id IN ${readableSpaceIds(viewer)}
       AND (${!opts.withoutFlagged} OR v.credential_flagged IS NOT TRUE)
     ORDER BY lower(p.title), p.id`)) as unknown as Array<{ id: string; title: string; rendition_of: string; file_name: string | null }>;
  for (const r of rows) out.set(r.rendition_of, [...(out.get(r.rendition_of) ?? []), { id: r.id, title: r.title, format: formatFrom(r.file_name, r.title) }]);
  return out;
}

/** The live doc this page is a rendition of, when the viewer reads it; null otherwise (or when it is not one). */
export async function documentOf(db: DbOrTx, viewer: Viewer, pageId: string): Promise<{ id: string; title: string } | null> {
  const [row] = (await db.execute(sql`
    SELECT d.id, d.title
      FROM pages f
      JOIN pages d ON d.organisation_id = f.organisation_id AND d.id = f.rendition_of
     WHERE f.organisation_id = ${viewer.organisationId} AND f.id = ${pageId}
       AND d.kind = 'doc' AND d.trashed_at IS NULL AND d.space_id IN ${readableSpaceIds(viewer)}`)) as unknown as Array<{ id: string; title: string }>;
  return row ?? null;
}

/** The pages a mark names, as `renditionIssue` judges them. */
export interface MarkEnd {
  id: string;
  kind: PageKind;
  spaceId: string;
  title: string;
  trashedAt: Date | null;
}

/**
 * Why `file` cannot be marked a rendition of `doc` (both pages the caller reads), or null: a live file page, and a live
 * doc in the same space that is not a folder (`docIsFolder`). `code` is the refusal's kind.
 */
export function renditionIssue(file: MarkEnd, doc: MarkEnd, docIsFolder: boolean, docSpace: string): { code: "invalid-argument" | "in-trash" | "other-space"; message: string } | null {
  const bad = (message: string) => ({ code: "invalid-argument" as const, message });
  if (file.kind !== "file") return bad(`${file.title} is ${file.kind === "doc" ? "a doc" : "an artifact"}: only a file page (a PDF, a Word copy) is marked a rendition of a doc.`);
  if (doc.kind !== "doc") return bad(`${doc.title} is ${doc.kind === "file" ? "a file" : "an artifact"}: a rendition is of a doc.`);
  if (docIsFolder) return bad(`${doc.title} is a folder, not a document.`);
  if (file.trashedAt || doc.trashedAt) return { code: "in-trash", message: `${file.trashedAt ? file.title : doc.title} is in the trash: restore it first.` };
  if (file.spaceId !== doc.spaceId) {
    return {
      code: "other-space",
      message: `${file.title} is in another space than ${doc.title}. A rendition is kept in its document's space, so that whoever reads one reads the other: move it into ${docSpace} first (move_page), then mark it.`,
    };
  }
  return null;
}

/** Whether a doc page the caller reads is a folder, by the facts `isFolder` reads. */
export async function isFolderPage(db: DbOrTx, pageId: string): Promise<boolean> {
  const [row] = (await db.execute(sql`
    SELECT p.kind, p.made_as_folder,
           EXISTS (SELECT 1 FROM pages c WHERE c.parent_id = p.id AND c.trashed_at IS NULL) AS holds,
           EXISTS (SELECT 1 FROM doc_state d WHERE d.page_id = p.id AND d.state <> 'idle') AS live,
           coalesce((SELECT v.blob_hash IS NULL AND coalesce(octet_length(v.markdown), 0) = 0 FROM versions v WHERE v.page_id = p.id ORDER BY v.number DESC LIMIT 1), true) AS empty
      FROM pages p WHERE p.id = ${pageId}`)) as unknown as Array<{ kind: PageKind; made_as_folder: boolean; holds: boolean; live: boolean; empty: boolean }>;
  return !!row && isFolder({ kind: row.kind, empty: row.empty, live: row.live, holdsPages: row.holds, madeAsFolder: row.made_as_folder });
}

/**
 * Marks (or, with `to` null, unmarks) a file page as a rendition of a doc, in the caller's transaction, audited as
 * `page.rendition` with the AI session it was made in (null outside one), so reverting the session takes it off.
 * `how` says who asked: an MCP call, a session's revert, or a person accepting the gardener's suggestion on screen
 * (`screen`, lib/waiting/decide.ts). The caller has checked the rights and the pages (`renditionIssue`). Answers what
 * it was before, and whether it changed.
 */
export async function setRendition(
  tx: Tx,
  input: { organisationId: string; actorId: string; pageId: string; to: string | null; session: string | null; how: "mcp" | "revert" | "screen"; revertOf?: string; expect?: string | null },
): Promise<{ before: string | null; changed: boolean }> {
  const [row] = await tx.select({ renditionOf: pages.renditionOf }).from(pages).where(and(eq(pages.organisationId, input.organisationId), eq(pages.id, input.pageId))).for("update");
  const before = row?.renditionOf ?? null;
  // `expect`: change it only while it is still what the caller read (a revert, which leaves a newer mark alone).
  if (!row || before === input.to || (input.expect !== undefined && before !== input.expect)) return { before, changed: false };
  await tx.update(pages).set({ renditionOf: input.to }).where(eq(pages.id, input.pageId));
  await tx.insert(audit).values({
    id: newId("aud"),
    organisationId: input.organisationId,
    actorId: input.actorId,
    action: "page.rendition",
    subjectKind: "page",
    subjectId: input.pageId,
    detail: { session: input.session, from: before, to: input.to, how: input.how, ...(input.revertOf ? { revertOf: input.revertOf } : {}) },
  });
  return { before, changed: true };
}

/**
 * An import's pairs (lib/import/renditions.ts), by page id, marked on the file pages it made: each only where the
 * file is a live file page with no mark yet and its doc a live doc in the same space. The import's own audit row
 * records the run. Export to PDF marks the page it makes for a doc's PDF the same way, its `renders` row the record
 * (lib/render/jobs.ts). Answers the file pages marked.
 */
export async function markImported(tx: Tx, organisationId: string, pairs: Array<{ file: string; doc: string }>): Promise<Set<string>> {
  if (!pairs.length) return new Set();
  const rows = (await tx.execute(sql`
    UPDATE pages f SET rendition_of = x.doc
      FROM unnest(${sql.param(pairs.map((p) => p.file))}::text[], ${sql.param(pairs.map((p) => p.doc))}::text[]) AS x(file, doc)
      JOIN pages d ON d.id = x.doc
     WHERE f.id = x.file AND f.organisation_id = ${organisationId} AND d.organisation_id = ${organisationId}
       AND f.kind = 'file' AND f.rendition_of IS NULL AND f.trashed_at IS NULL
       AND d.kind = 'doc' AND d.trashed_at IS NULL AND d.space_id = f.space_id
    RETURNING f.id`)) as unknown as Array<{ id: string }>;
  return new Set(rows.map((r) => r.id));
}

// ---------------------------------------------------------------------------------------------
// What to mark: the importer's rule over a space already here

/** A pair the rule proposes: the file, its doc, and why (the import's rule, or what a client import said). */
export interface RenditionSuggestion {
  file: RenditionRef;
  doc: { id: string; title: string };
  rule: "same-name" | "client-import";
  place: RenditionPlace | null;
}

interface SpacePageRow {
  id: string;
  title: string;
  kind: PageKind;
  parent_id: string | null;
  template_scope: string | null;
  made_as_folder: boolean;
  holds: boolean;
  empty: boolean | null;
  rendition_of: string | null;
  client_meta: ClientMeta | null;
  file_name: string | null;
}

/**
 * The files in a space the viewer reads that look like renditions of its docs and are not marked yet: by the
 * importer's rule (lib/import/renditions.ts), and each pair a client import said is one document in two formats
 * (`client_meta.pairedWith`). Read only: it writes nothing, and names only pages of the space. Null when the viewer
 * cannot read the space.
 */
export async function suggestRenditions(db: DbOrTx, viewer: Viewer, spaceId: string): Promise<{ suggestions: RenditionSuggestion[]; unsure: Array<{ file: RenditionRef; docs: Array<{ id: string; title: string }> }>; marked: number } | null> {
  const space = await getSpace(db, viewer, { id: spaceId });
  if (!space) return null;
  const rows = (await db.execute(sql`
    SELECT p.id, p.title, p.kind, p.parent_id, p.template_scope, p.made_as_folder, p.rendition_of, p.client_meta,
           EXISTS (SELECT 1 FROM pages c WHERE c.parent_id = p.id AND c.trashed_at IS NULL) AS holds,
           v.blob_hash IS NULL AND coalesce(octet_length(v.markdown), 0) = 0 AS empty, v.file_name
      FROM pages p
      LEFT JOIN LATERAL (SELECT blob_hash, markdown, file_name FROM versions WHERE page_id = p.id ORDER BY number DESC LIMIT 1) v ON true
     WHERE p.organisation_id = ${viewer.organisationId} AND p.space_id = ${space.id} AND p.trashed_at IS NULL
     ORDER BY p.id`)) as unknown as SpacePageRow[];
  const byId = new Map(rows.map((r) => [r.id, r]));
  const folders = new Map<string, RenditionFolder>(rows.map((r) => [r.id, { name: r.title, parent: r.parent_id }]));
  const folder = (r: SpacePageRow) => isFolder({ kind: r.kind, empty: r.empty ?? true, live: false, holdsPages: r.holds, madeAsFolder: r.made_as_folder });
  const ref = (r: SpacePageRow): RenditionRef => ({ id: r.id, title: r.title, format: formatFrom(r.file_name, r.title) });
  const candidates: RenditionCandidate[] = rows
    .filter((r) => !r.template_scope && (r.kind === "doc" ? !folder(r) : r.kind === "file" && !r.rendition_of))
    .map((r) => ({ id: r.id, kind: r.kind, space: space.id, parent: r.parent_id, names: [r.title, ...(r.file_name ? [r.file_name] : [])] }));
  const { pairs, unsure } = pairRenditions(candidates, folders);
  const suggestions: RenditionSuggestion[] = pairs.map((p) => ({ file: ref(byId.get(p.file)!), doc: { id: p.doc, title: byId.get(p.doc)!.title }, rule: "same-name", place: p.place }));
  // What a client import said: the same document in its other format, a doc and a file both here.
  const named = new Set(pairs.map((p) => p.file));
  for (const c of candidates) {
    const other = c.kind === "file" && !named.has(c.id) ? byId.get(byId.get(c.id)!.client_meta?.pairedWith ?? "") : undefined;
    if (!other || other.kind !== "doc" || other.template_scope || folder(other)) continue;
    suggestions.push({ file: ref(byId.get(c.id)!), doc: { id: other.id, title: other.title }, rule: "client-import", place: null });
    named.add(c.id);
  }
  suggestions.sort((a, b) => a.file.title.localeCompare(b.file.title) || a.file.id.localeCompare(b.file.id));
  return {
    suggestions,
    unsure: unsure.filter((u) => !named.has(u.file)).map((u) => ({ file: ref(byId.get(u.file)!), docs: u.docs.map((d) => ({ id: d, title: byId.get(d)!.title })) })),
    marked: rows.filter((r) => r.rendition_of).length,
  };
}

// ---------------------------------------------------------------------------------------------
// Reverting an AI session's marks (lib/ai-sessions/revert.ts)

export type RenditionRevertOutcome = "reverted" | "changed-since" | "read-only";

export interface RenditionRevert {
  pageId: string;
  title: string;
  outcome: RenditionRevertOutcome;
  /** What it is (or would be) marked as afterwards: the doc's id, or null. */
  renditionOf: string | null;
}

/** Each outcome's words, before (a dry run) and after. */
export const RENDITION_REVERT_WORDS: Record<RenditionRevertOutcome, { would: string; did: string }> = {
  reverted: { would: "Its rendition mark would go back to how it was before the session.", did: "Its rendition mark is back to how it was before the session." },
  "changed-since": { would: "Left as it is: someone marked it again after the session.", did: "Left as it is: someone marked it again after the session." },
  "read-only": { would: "Left as it is: you cannot edit this page.", did: "Left as it is: you cannot edit this page." },
};

/** Each page the session marked or unmarked: what it was before the session's first mark, and after its last. */
async function sessionMarks(db: DbOrTx, organisationId: string, sessionId: string): Promise<Map<string, { from: string | null; to: string | null }>> {
  const rows = await db
    .select({ pageId: audit.subjectId, detail: audit.detail })
    .from(audit)
    .where(and(eq(audit.organisationId, organisationId), eq(audit.action, "page.rendition"), sql`${audit.detail}->>'session' = ${sessionId}`))
    .orderBy(asc(audit.createdAt), asc(audit.id));
  const out = new Map<string, { from: string | null; to: string | null }>();
  for (const r of rows) {
    const d = r.detail as { from: string | null; to: string | null };
    out.set(r.pageId, { from: out.get(r.pageId)?.from ?? d.from, to: d.to });
  }
  return out;
}

/** Whether the newest mark on a page is the session's: one after it (a person's, or a revert's) means someone marked it since. */
async function markedLastBy(db: DbOrTx, organisationId: string, pageId: string, sessionId: string): Promise<boolean> {
  const [last] = await db
    .select({ detail: audit.detail })
    .from(audit)
    .where(and(eq(audit.organisationId, organisationId), eq(audit.action, "page.rendition"), eq(audit.subjectId, pageId)))
    .orderBy(desc(audit.createdAt), desc(audit.id))
    .limit(1);
  return (last?.detail as { session?: string | null } | undefined)?.session === sessionId;
}

/** Whether the session marked any page this reader can open. */
export async function sessionMarksSeen(db: Db, reader: Viewer, sessionId: string): Promise<boolean> {
  for (const pageId of (await sessionMarks(db, reader.organisationId, sessionId)).keys()) if (await getPage(db, reader, pageId)) return true;
  return false;
}

/**
 * Takes off (or, with `dryRun`, says it would take off) every rendition mark the session made on a page `person` can
 * open: each goes back to what it was before the session's first mark, unless someone has marked it since (left, for a
 * person) or `person` cannot edit it. A page they cannot open is never touched or named. A second run finds each page
 * as it was, and changes nothing; one marked again after a revert, even as the session had it, is someone's since.
 */
export async function revertSessionRenditions(db: Db, person: Viewer, sessionId: string, opts: { dryRun: boolean }): Promise<RenditionRevert[]> {
  const out: RenditionRevert[] = [];
  const marks = await sessionMarks(db, person.organisationId, sessionId);
  for (const pageId of [...marks.keys()].sort()) {
    const page = await getPage(db, person, pageId);
    if (!page) continue;
    const { from, to } = marks.get(pageId)!;
    const [now] = await db.select({ renditionOf: pages.renditionOf }).from(pages).where(eq(pages.id, pageId));
    const current = now?.renditionOf ?? null;
    // A doc purged from the trash since cannot be named again.
    const back = from && (await db.select({ id: pages.id }).from(pages).where(and(eq(pages.organisationId, person.organisationId), eq(pages.id, from)))).length ? from : null;
    if (current === back) out.push({ pageId, title: page.title, outcome: "reverted", renditionOf: current });
    else if (current !== to || !(await markedLastBy(db, person.organisationId, pageId, sessionId))) out.push({ pageId, title: page.title, outcome: "changed-since", renditionOf: current });
    else if (page.space.kind === "mirrored" || !spaceRightIncludes(page.space.right, "edit")) out.push({ pageId, title: page.title, outcome: "read-only", renditionOf: current });
    else {
      if (!opts.dryRun) {
        await db.transaction((tx) => setRendition(tx, { organisationId: person.organisationId, actorId: person.id, pageId, to: back, session: null, how: "revert", revertOf: sessionId, expect: to }));
      }
      out.push({ pageId, title: page.title, outcome: "reverted", renditionOf: back });
    }
  }
  return out;
}
