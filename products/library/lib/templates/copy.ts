/**
 * New from template (design §7.2): a template and every live page inside it, copied
 * from their latest versions into a place the person may edit.
 *
 * - **What is copied.** A doc as its first version, noted "From <template>, version <n>"; a file by its
 *   blob (stored once, referred to again); an artifact with its files. Each copy is the person's, made
 *   on channel `editor`, and is an ordinary page: a copy of a template is not a template.
 * - **Links between the template's pages** lead to the copies. A `[[Title]]` would otherwise resolve,
 *   oldest first, back to the template, so each one that resolves to a page being copied becomes a link
 *   to its copy's address (`retargetTitleLinks`), and a link or image by a copied page's address is
 *   pointed at the copy. An image a doc shows comes with it, held by the copy.
 * - **What is refused before anything is written.** A template the person cannot read, one in the
 *   trash and a page that is not one are all one answer (§7.5). A template this space does not offer
 *   (another space's own, or the organisation's where its managers switched them off). A place the
 *   person cannot edit. A template holding a flagged version (§16.4: a copy would spread the value), and
 *   one with more than `LIBRARY_TEMPLATE_MAX_PAGES` pages.
 * - **Marks** (0059): each copy is marked as its original is now, internal or for clients, and confidential, so a copy
 *   of a page a room refuses is refused too (`keptFromRooms`). Audited as any marking is (`page.classified`, naming
 *   the page it was copied from).
 * - **Keys** (0047): each copy takes its template page's key where the target space has it free, and the answer
 *   names each one left off because a live page there has it already.
 * - **How it is written.** One transaction per page, parent first, so no transaction holds the target
 *   space's locks for the whole tree (a page made takes its space's links lock until it commits). Every
 *   page is made before any is written, so a page's links resolve to pages copied after it. Each file,
 *   asset and image is held to the target space's upload quota as an upload is (§15.4). A refusal part
 *   way (the quota, a right taken away meanwhile) moves what was made to the trash, so no half-copied
 *   template is left in the tree.
 */
import { and, desc, eq, inArray, isNotNull, isNull, sql } from "drizzle-orm";
import { togetherSettings } from "@/lib/config/env";
import { getDb, type Db, type Tx } from "@/lib/db/client";
import { artifactAssets, artifactMeta, audit, blobs, links, pages, spaces, versions, type PageKind } from "@/lib/db/schema";
import { newId } from "@/lib/ids";
import { holdBlob, referenceFromPage, referenceFromVersion } from "@/lib/files/blobs";
import { refuseIfFull, refuseOverQuota, type OverQuota } from "@/lib/files/quota";
import { blobStore, type BlobStore } from "@/lib/files/store";
import { changeBy } from "@/lib/changes/by";
import { withPageLock } from "@/lib/doc/log";
import { retargetTitleLinks } from "@/lib/links/parse";
import { NOT_MARKED } from "@/lib/pages/classification";
import { KeyTakenError } from "@/lib/pages/keys";
import { insertPage, lockSpace, newPagePlace } from "@/lib/pages/write";
import { MirroredError, NotFoundError, readableSpace, requireSpaceRight, type Viewer } from "@/lib/spaces/access";
import { insertVersion } from "@/lib/write/versions";
import { offersOrganisationTemplates } from "./settings";

export interface CopyInput {
  templateId: string;
  /** Where the copy goes: a space the person may edit, and a live page in it, or its top level. */
  spaceId: string;
  parentId?: string | null;
  /** The copy's title; the template's when left out. Its pages inside keep theirs. */
  title?: string | null;
  /** An AI's copy (MCP's `save_page` with `from_template`): its versions are AI writes in its session, so reverting the session trashes the copy. */
  mcpSessionId?: string | null;
}

export type CopyRefusal = { ok: false; reason: "not-found" | "not-offered" | "forbidden" | "mirrored" | "flagged" | "too-many" | "purged"; message: string } | OverQuota;

export interface Copied {
  ok: true;
  /** The copy of the template itself. */
  pageId: string;
  /** How many pages were made, the template's own copy included. */
  pages: number;
  /** The template pages' keys a live page in the target space has already, so their copies have none (0047). */
  keysLeftOff: string[];
}

/** A space filled from its type's starting template (lib/templates/starting.ts): what was made, and what it already had. */
export interface Filled {
  ok: true;
  /** The pages made, in tree order. */
  made: Array<{ id: string; title: string }>;
  /** How many of the template's pages the space had already, each left as it was. */
  kept: number;
  keysLeftOff: string[];
}

export const TEMPLATE_NOT_FOUND = "That template does not exist, or you cannot open it.";

/** A page's address and an image's, as links and the editor write them (`/p/<id>`, `imageUrl`). */
const PAGE_ID = /pge_[0-9A-Za-z]{16}/g;
const IMAGE_URL = /\/api\/pages\/(pge_[0-9A-Za-z]{16})\/images\/([0-9a-f]{64})/g;

interface TreeRow {
  id: string;
  parentId: string | null;
  title: string;
  kind: PageKind;
  madeAsFolder: boolean;
  sortKey: string;
  key: string | null;
}

interface Latest {
  id: string;
  number: number;
  markdown: string | null;
  blobHash: string | null;
  fileName: string | null;
  credentialFlagged: boolean;
}

/** Thrown inside a page's transaction to roll it back with the answer. */
class Refused extends Error {
  constructor(readonly result: CopyRefusal) {
    super(result.message);
  }
}

type Deps = { db?: Db; store?: BlobStore; maxPages?: number };

export async function copyTemplate(viewer: Viewer, input: CopyInput, d: Deps = {}): Promise<Copied | CopyRefusal> {
  const done = await copyPages(viewer, input, d, "template");
  return done.ok ? { ok: true, pageId: done.rootCopy!, pages: done.made.length, keysLeftOff: done.keysLeftOff } : done;
}

/**
 * A space starting from its type's template, or an admin adding what is missing from it (lib/templates/starting.ts):
 * the template's pages at the top of the space, as New from template copies them, with three differences. It is not
 * held to the space's "offer the organisation's templates" switch (the type's template is an admin's choice for every
 * space of the type); a template that is a folder brings what it holds, not itself; and a template page the space has
 * already, by its key anywhere in the space or else by its title in the place it would go, is left exactly as it is, what
 * goes under it going under that page. Nothing is moved, renamed or written over.
 */
export async function fillFromTemplate(viewer: Viewer, input: { templateId: string; spaceId: string; mcpSessionId?: string | null }, d: Deps = {}): Promise<Filled | CopyRefusal> {
  const done = await copyPages(viewer, { ...input, parentId: null, title: null }, d, "start");
  return done.ok ? { ok: true, made: done.made, kept: done.kept, keysLeftOff: done.keysLeftOff } : done;
}

export const PAGE_NOT_FOUND = "That page does not exist, or you cannot open it.";

/**
 * Duplicate (a page's "More actions"): any live page the person can read, and every live page inside it, copied from
 * their latest versions to sit beside it as "Copy of <title>", exactly as New from template copies a template (the
 * same refusals, the same quota, links between the copied pages leading to the copies). It needs the edit right in the
 * page's space, as a new page there does. The copies are ordinary pages: not templates, and with no keys, which stay
 * the originals' (0047).
 */
export async function duplicatePage(viewer: Viewer, input: { pageId: string; title?: string | null; mcpSessionId?: string | null }, d: Deps = {}): Promise<Copied | CopyRefusal> {
  const done = await copyPages(viewer, { templateId: input.pageId, spaceId: "", title: input.title, mcpSessionId: input.mcpSessionId }, d, "duplicate");
  return done.ok ? { ok: true, pageId: done.rootCopy!, pages: done.made.length, keysLeftOff: [] } : done;
}

async function copyPages(
  viewer: Viewer,
  input: CopyInput,
  d: Deps,
  mode: "template" | "start" | "duplicate",
): Promise<{ ok: true; rootCopy: string | null; made: Array<{ id: string; title: string }>; kept: number; keysLeftOff: string[] } | CopyRefusal> {
  const db = d.db ?? getDb();
  const max = d.maxPages ?? togetherSettings().templateMaxPages;
  const org = viewer.organisationId;
  const start = mode === "start";
  const duplicate = mode === "duplicate";

  // The template: a live page the person can read, marked as one. A duplicate is of any live page they can read.
  const [template] = await db
    .select({ id: pages.id, title: pages.title, spaceId: pages.spaceId, parentId: pages.parentId, scope: pages.templateScope, trashedAt: pages.trashedAt })
    .from(pages)
    .innerJoin(spaces, eq(spaces.id, pages.spaceId))
    .where(and(eq(pages.id, input.templateId), readableSpace(viewer)));
  if (!template || template.trashedAt || (!duplicate && !template.scope)) return { ok: false, reason: "not-found", message: duplicate ? PAGE_NOT_FOUND : TEMPLATE_NOT_FOUND };

  // A duplicate sits beside its original; a template's copy goes where it was asked for.
  const placed = await place(
    db,
    viewer,
    duplicate
      ? { spaceId: template.spaceId, parentId: template.parentId, title: (input.title?.trim() || `Copy of ${template.title}`).slice(0, 200) }
      : { spaceId: input.spaceId, parentId: input.parentId ?? null, title: input.title?.trim() || template.title },
  );
  if ("ok" in placed) return placed;
  const spaceId = placed.spaceId;
  if (!duplicate && template.spaceId !== spaceId && !(template.scope === "organisation" && (start || (await offersOrganisationTemplates(db, spaceId))))) {
    return { ok: false, reason: "not-offered", message: "That template is not offered in this space." };
  }

  // Its pages, read once; more than the limit is refused before anything is written.
  const tree = await subtree(db, template.id, template.spaceId, max + 1);
  if (tree.length > max) {
    return { ok: false, reason: "too-many", message: `${template.title} holds more than ${max} pages, and one copy takes at most ${max}. Copy a smaller part of it.` };
  }
  const ids = tree.map((p) => p.id);
  const latest = new Map<string, Latest>(
    (
      await db
        .selectDistinctOn([versions.pageId], { pageId: versions.pageId, id: versions.id, number: versions.number, markdown: versions.markdown, blobHash: versions.blobHash, fileName: versions.fileName, credentialFlagged: versions.credentialFlagged })
        .from(versions)
        .where(and(eq(versions.organisationId, org), inArray(versions.pageId, ids)))
        .orderBy(versions.pageId, desc(versions.number))
    ).map(({ pageId, ...v }) => [pageId, v]),
  );
  for (const p of tree) {
    const v = latest.get(p.id);
    if (v?.credentialFlagged) {
      return {
        ok: false,
        reason: "flagged",
        message: `${p.title} holds something shaped like a credential, or is a file not yet checked for one, so ${duplicate ? "this page" : "this template"} cannot be copied until the value is removed or a manager releases it.`,
      };
    }
    if (v && v.markdown === null && v.blobHash === null) return { ok: false, reason: "purged", message: `${p.title}'s file was purged, so ${duplicate ? "this page" : "this template"} cannot be copied whole.` };
  }

  // What each page brings: its links to the others, the files an artifact uses, the images a doc shows.
  const versionIds = [...latest.values()].map((v) => v.id);
  const docs = tree.filter((p) => p.kind === "doc" && latest.get(p.id)?.markdown);
  const titleLinks = new Map<string, string>();
  for (const l of docs.length
    ? await db
        .select({ fromPageId: links.fromPageId, fromVersion: links.fromVersion, ordinal: links.ordinal, toPageId: links.toPageId })
        .from(links)
        .where(and(eq(links.organisationId, org), inArray(links.fromPageId, docs.map((p) => p.id)), inArray(links.toPageId, ids), isNotNull(links.targetTitle)))
    : []) {
    if (l.fromVersion === latest.get(l.fromPageId)?.number) titleLinks.set(`${l.fromPageId}:${l.ordinal}`, l.toPageId!);
  }
  const assets = new Map<string, Array<typeof artifactAssets.$inferSelect>>();
  const meta = new Map<string, typeof artifactMeta.$inferSelect>();
  if (tree.some((p) => p.kind === "artifact") && versionIds.length) {
    for (const a of await db.select().from(artifactAssets).where(inArray(artifactAssets.versionId, versionIds))) assets.set(a.versionId, [...(assets.get(a.versionId) ?? []), a]);
    for (const m of await db.select().from(artifactMeta).where(inArray(artifactMeta.versionId, versionIds))) meta.set(m.versionId, m);
  }
  const shown = docs.flatMap((p) => [...latest.get(p.id)!.markdown!.matchAll(IMAGE_URL)].map((m) => ({ page: m[1]!, hash: m[2]! }))).filter((i) => ids.includes(i.page));
  const holds = new Set<string>();
  if (shown.length) {
    const rows = (await db.execute(sql`
      SELECT DISTINCT coalesce(r.page_id, v.page_id) AS page_id, r.hash FROM blob_refs r LEFT JOIN versions v ON v.id = r.version_id
       WHERE r.hash = ANY(${sql.param([...new Set(shown.map((i) => i.hash))])}::text[]) AND coalesce(r.page_id, v.page_id) = ANY(${sql.param(ids)}::text[])`)) as unknown as Array<{ page_id: string; hash: string }>;
    for (const r of rows) holds.add(`${r.page_id}:${r.hash}`);
  }
  const hashes = [
    ...new Set([
      ...tree.flatMap((p) => (p.kind === "doc" ? [] : (latest.get(p.id)?.blobHash ?? []))),
      ...[...assets.values()].flat().map((a) => a.blobHash),
      ...shown.filter((i) => holds.has(`${i.page}:${i.hash}`)).map((i) => i.hash),
    ]),
  ];
  const size = new Map(hashes.length ? (await db.select({ hash: blobs.hash, size: blobs.size }).from(blobs).where(inArray(blobs.hash, hashes))).map((b) => [b.hash, b.size]) : []);
  if (hashes.length) {
    const full = await refuseIfFull(db, spaceId);
    if (full) return full;
  }

  // Starting a space: a template that is a folder brings what it holds, and what the space has already is kept.
  const rootLatest = latest.get(template.id);
  const contentsOnly = start && tree[0]!.kind === "doc" && !rootLatest?.markdown && !rootLatest?.blobHash && (tree.length > 1 || tree[0]!.madeAsFolder);
  const present = start ? await standing(db, spaceId, tree, template.id, contentsOnly) : new Map<string, string>();

  const byId = new Map(tree.map((p) => [p.id, p]));
  const path = (p: TreeRow): string => (p.id === template.id ? template.title : `${path(byId.get(p.parentId!)!)} / ${p.title}`);
  const store = d.store ?? blobStore();
  // Each template page's copy, as it is made.
  const copyOf = new Map<string, string>();
  // The pages this copy made (never one the space had already, which `copyOf` also maps to).
  const made: TreeRow[] = [];
  const keysLeftOff: string[] = [];
  const parentOf = (p: TreeRow): string | null => (p.id === template.id || (contentsOnly && p.parentId === template.id) ? placed.parentId : copyOf.get(p.parentId!)!);

  const makePage = async (tx: Tx, p: TreeRow): Promise<string> => {
    const root = p.id === template.id;
    if (root) {
      const again = await place(tx, viewer, placed);
      if ("ok" in again) throw new Refused(again);
    } else await requireSpaceRight(tx, viewer, spaceId, "edit");
    const make = async (key: string | null) => {
      const id = await insertPage(tx, { organisationId: org, spaceId, parentId: parentOf(p), title: root ? placed.title : p.title, kind: p.kind, madeAsFolder: p.madeAsFolder, key });
      // The copy is marked as its original is at this moment (0059): what keeps a page out of a room is not lost by copying it.
      const [from] = await tx.select({ audience: pages.audience, confidential: pages.confidential }).from(pages).where(eq(pages.id, p.id));
      const marks = { audience: from?.audience ?? null, confidential: from?.confidential === true };
      if (marks.audience !== null || marks.confidential) {
        await tx.update(pages).set(marks).where(eq(pages.id, id));
        await tx.insert(audit).values({
          id: newId("aud"),
          organisationId: org,
          actorId: viewer.id,
          action: "page.classified",
          subjectKind: "page",
          subjectId: id,
          detail: { from: NOT_MARKED, to: marks, how: input.mcpSessionId ? "mcp" : "screen", copiedFrom: p.id },
        });
      }
      return id;
    };
    // A duplicate's keys stay the originals': a tool writing by one keeps writing to the page it always did.
    if (duplicate) return make(null);
    try {
      return await make(p.key);
    } catch (e) {
      // Refused before any row is written, so the transaction carries on: the copy is made without the key.
      if (!(e instanceof KeyTakenError)) throw e;
      keysLeftOff.push(e.key);
      return make(null);
    }
  };

  const writeVersion = async (tx: Tx, p: TreeRow, v: Latest) => {
    await requireSpaceRight(tx, viewer, spaceId, "edit");
    const id = copyOf.get(p.id)!;
    const hold = async (hash: string) => {
      const blob = { hash, size: size.get(hash)! };
      // The space's quota lock before the bytes' row lock, the order an upload takes them in (lib/files/quota.ts).
      const over = await refuseOverQuota(tx, spaceId, blob);
      if (over) throw new Refused(over);
      await holdBlob(tx, store, blob);
    };
    const base = {
      organisationId: org,
      pageId: id,
      authorIds: [viewer.id],
      channel: input.mcpSessionId ? ("mcp" as const) : ("editor" as const),
      mcpSessionId: input.mcpSessionId ?? null,
      note: `From ${path(p)}, version ${v.number}`,
    };
    if (v.markdown !== null) {
      const images = new Set<string>();
      let markdown = retargetTitleLinks(v.markdown, (link) => {
        const to = titleLinks.get(`${p.id}:${link.ordinal}`);
        return to ? `/p/${copyOf.get(to)}` : null;
      }) ?? v.markdown;
      // An image the template's pages hold is shown through this copy, which holds it from now on.
      markdown = markdown.replace(IMAGE_URL, (url, page: string, hash: string) => {
        if (!holds.has(`${page}:${hash}`)) return url;
        images.add(hash);
        return url.replace(page, id);
      });
      markdown = markdown.replace(PAGE_ID, (pageId) => copyOf.get(pageId) ?? pageId);
      for (const hash of images) {
        await hold(hash);
        await referenceFromPage(tx, { organisationId: org, pageId: id, hash });
      }
      await insertVersion(tx, { ...base, markdown });
    } else if (p.kind === "file") {
      await hold(v.blobHash!);
      await insertVersion(tx, { ...base, file: { hash: v.blobHash!, name: v.fileName } });
    } else {
      // An artifact: its HTML, then each file it uses, as a save writes them (lib/artifacts/write.ts).
      // It was scanned at its save and not flagged, so its copy carries nothing to flag.
      await hold(v.blobHash!);
      const { id: versionId } = await insertVersion(tx, { ...base, artifact: { hash: v.blobHash!, hits: [] } });
      for (const a of assets.get(v.id) ?? []) {
        await hold(a.blobHash);
        await tx.insert(artifactAssets).values({ organisationId: org, versionId, path: a.path, blobHash: a.blobHash, contentType: a.contentType, size: a.size });
        await referenceFromVersion(tx, { organisationId: org, versionId, hash: a.blobHash });
      }
      const m = meta.get(v.id);
      if (m) await tx.insert(artifactMeta).values({ organisationId: org, versionId, sections: m.sections, readerFields: m.readerFields, dropped: m.dropped });
    }
  };

  try {
    // Every page first, parent first, then each one written: a page's links may name a page after it.
    for (const p of tree) {
      if (contentsOnly && p.id === template.id) continue;
      const there = present.get(p.id);
      if (there) {
        copyOf.set(p.id, there);
        continue;
      }
      copyOf.set(p.id, await db.transaction((tx) => makePage(tx, p)));
      made.push(p);
    }
    for (const p of made) {
      const v = latest.get(p.id);
      // An artifact never saved has no version to copy, as a new one has none.
      if (v) await withPageLock(db, copyOf.get(p.id)!, (tx) => writeVersion(tx, p, v));
    }
  } catch (e) {
    if (made.length) {
      // What was made goes to the trash together, as a trashed page and its children go.
      await db.transaction(async (tx) => {
        await lockSpace(tx, spaceId);
        // 0056's feed says who trashed them: whoever copied, over MCP in their session when an AI did.
        await changeBy(tx, input.mcpSessionId ? { id: viewer.id, via: "mcp", session: input.mcpSessionId } : { id: viewer.id });
        await tx.update(pages).set({ trashedAt: sql`now()` }).where(and(inArray(pages.id, made.map((p) => copyOf.get(p.id)!)), isNull(pages.trashedAt)));
      });
    }
    if (e instanceof Refused) return e.result;
    throw e;
  }
  return {
    ok: true,
    rootCopy: copyOf.get(template.id) ?? null,
    made: made.map((p) => ({ id: copyOf.get(p.id)!, title: p.id === template.id ? placed.title : p.title })),
    kept: present.size,
    keysLeftOff,
  };
}

/**
 * Which of a template's pages a space has already, for a fill (`fillFromTemplate`): each to the live page standing for
 * it there, by its key anywhere in the space, else by its title (ignoring case) in the place it would go. A page whose
 * parent is to be made new is new itself. Parents come first in `tree`, so a match below a kept page is found under it.
 */
async function standing(db: Db, spaceId: string, tree: TreeRow[], rootId: string, contentsOnly: boolean): Promise<Map<string, string>> {
  const live = await db.select({ id: pages.id, parentId: pages.parentId, title: pages.title, key: pages.key }).from(pages).where(and(eq(pages.spaceId, spaceId), isNull(pages.trashedAt)));
  const byKey = new Map(live.flatMap((p) => (p.key ? [[p.key, p.id] as const] : [])));
  const out = new Map<string, string>();
  const taken = new Set<string>();
  const same = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();
  for (const p of tree) {
    if (contentsOnly && p.id === rootId) continue;
    const top = p.id === rootId || (contentsOnly && p.parentId === rootId);
    // Where it would go: the top of the space, or under the page standing for its parent; undefined when that is new.
    const under = top ? null : out.get(p.parentId!);
    let found = p.key ? byKey.get(p.key) : undefined;
    if (!found && under !== undefined) found = live.find((l) => !taken.has(l.id) && l.parentId === under && same(l.title, p.title))?.id;
    if (found && !taken.has(found)) {
      out.set(p.id, found);
      taken.add(found);
    }
  }
  return out;
}

/** Where the copy goes, checked as a new page's place is (`newPagePlace`), or the refusal a person reads. */
async function place(db: Db | Tx, viewer: Viewer, at: { spaceId: string; parentId: string | null; title: string }): Promise<{ spaceId: string; parentId: string | null; title: string } | CopyRefusal> {
  try {
    return await newPagePlace(db, viewer, at);
  } catch (e) {
    if (e instanceof NotFoundError) return { ok: false, reason: "not-found", message: e.message };
    if (e instanceof MirroredError) return { ok: false, reason: "mirrored", message: e.message };
    if (e instanceof Error) return { ok: false, reason: "forbidden", message: e.message };
    throw e;
  }
}

/**
 * The template and its live pages, in tree order: each page, then what it holds, siblings in their order.
 * At most `limit` rows are read, so a template far past the limit costs no more than one at it.
 */
async function subtree(db: Db, rootId: string, spaceId: string, limit: number): Promise<TreeRow[]> {
  const rows = (await db.execute(sql`
    WITH RECURSIVE down AS (
      SELECT id FROM pages WHERE id = ${rootId}
      UNION ALL
      SELECT c.id FROM pages c JOIN down ON c.space_id = ${spaceId} AND c.parent_id = down.id WHERE c.trashed_at IS NULL
    )
    SELECT p.id, p.parent_id, p.title, p.kind, p.made_as_folder, p.sort_key, p.key FROM pages p WHERE p.id IN (SELECT id FROM down LIMIT ${limit})`)) as unknown as Array<{
    id: string;
    parent_id: string | null;
    title: string;
    kind: PageKind;
    made_as_folder: boolean;
    sort_key: string;
    key: string | null;
  }>;
  const children = new Map<string, TreeRow[]>();
  let root: TreeRow | null = null;
  for (const r of rows) {
    const row = { id: r.id, parentId: r.parent_id, title: r.title, kind: r.kind, madeAsFolder: r.made_as_folder, sortKey: r.sort_key, key: r.key };
    if (r.id === rootId) root = row;
    else children.set(r.parent_id!, [...(children.get(r.parent_id!) ?? []), row]);
  }
  // Sort keys compare byte by byte (COLLATE "C"), as the tree orders them.
  const order = (a: TreeRow, b: TreeRow) => (a.sortKey < b.sortKey ? -1 : a.sortKey > b.sortKey ? 1 : a.id < b.id ? -1 : 1);
  const out: TreeRow[] = [];
  const walk = (p: TreeRow) => {
    out.push(p);
    for (const c of (children.get(p.id) ?? []).sort(order)) walk(c);
  };
  if (root) walk(root);
  // Past the limit the walk may miss rows the cut left without their parent; the count is what matters then.
  return rows.length > out.length ? rows.map((r) => ({ id: r.id, parentId: r.parent_id, title: r.title, kind: r.kind, madeAsFolder: r.made_as_folder, sortKey: r.sort_key, key: r.key })) : out;
}
