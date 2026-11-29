import { and, eq } from "drizzle-orm";
import type { DbOrTx } from "@/lib/db/client";
import { versions, type PageKind } from "@/lib/db/schema";
import { fileVersions } from "@/lib/files/read";
import type { Viewer } from "@/lib/spaces/access";
import { pageFacts, pagesInside } from "@/lib/pages/overview";
import { breadcrumbs, getPage, latestVersion } from "@/lib/pages/queries";

/**
 * A page read in place, beside whatever the reader is looking at (components/preview): where it is, a doc's
 * markdown, a file's version to preview, and the pages directly inside it. Found through `getPage`, the
 * page route's own check, so a page the reader cannot open is null here exactly as it is a 404 there.
 * `version` names an older one (history's version numbers, a file's `?v=`); without it, the newest. An
 * artifact's frame stays on the full page; its kind is enough for the panel to say so.
 */
export interface PagePreview {
  id: string;
  title: string;
  kind: PageKind;
  folder: boolean;
  trashed: boolean;
  space: { name: string; slug: string };
  crumbs: Array<{ id: string; title: string }>;
  /** The version shown, and whether it is the newest. */
  version: { number: number; latest: boolean } | null;
  /** A doc's text at that version; null for a file or an artifact. */
  markdown: string | null;
  /** A file's version at that number, null once purged (the full page says why). */
  file: { name: string; size: number; contentType: string } | null;
  inside: Array<{ id: string; title: string; kind: PageKind }>;
}

export async function pagePreview(db: DbOrTx, viewer: Viewer, pageId: string, opts: { version?: number } = {}): Promise<PagePreview | null> {
  const page = await getPage(db, viewer, pageId);
  if (!page) return null;
  const [crumbs, latest, facts, inside] = await Promise.all([
    breadcrumbs(db, page),
    latestVersion(db, page.id),
    pageFacts(db, viewer, [page.id]),
    page.trashedAt ? Promise.resolve([]) : pagesInside(db, viewer, page),
  ]);
  const number = opts.version && latest && opts.version <= latest.number ? opts.version : (latest?.number ?? null);
  let markdown: string | null = null;
  let file: PagePreview["file"] = null;
  if (number !== null && page.kind === "doc") {
    if (number === latest!.number) markdown = latest!.markdown ?? "";
    else {
      const [row] = await db.select({ markdown: versions.markdown }).from(versions).where(and(eq(versions.pageId, page.id), eq(versions.number, number)));
      markdown = row?.markdown ?? "";
    }
  } else if (number !== null && page.kind === "file" && !page.trashedAt) {
    const v = (await fileVersions(db, viewer, page.id))?.find((x) => x.number === number);
    if (v && !v.purgedAt && v.contentType) file = { name: v.fileName ?? page.title, size: v.size ?? 0, contentType: v.contentType };
  }
  return {
    id: page.id,
    title: page.title,
    kind: page.kind,
    folder: facts.get(page.id)?.folder ?? false,
    trashed: !!page.trashedAt,
    space: { name: page.space.name, slug: page.space.slug },
    crumbs,
    version: number === null ? null : { number, latest: number === latest!.number },
    markdown,
    file,
    inside: inside.filter((p) => p.parentId === page.id).map((p) => ({ id: p.id, title: p.title, kind: p.kind })),
  };
}
