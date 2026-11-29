import { and, desc, eq } from "drizzle-orm";
import { getDb } from "@/lib/db/client";
import { versions, type PageKind } from "@/lib/db/schema";
import { commentAccess } from "@/lib/comments/access";
import { threadViews } from "@/lib/comments/read";
import type { Viewer } from "@/lib/spaces/access";
import { PageThreadsList } from "./PageThreadsList";

/**
 * Threads on a page as a whole (design §6.8), for a page that is not drawn live (a file, an artifact, a
 * mirrored doc), under its body. A live doc's threads are drawn by components/comments/LiveComments.tsx.
 * `canComment` is the page view's decision from the space's setting (lib/spaces/collaboration.ts).
 *
 * A mirrored doc's threads on its passages (an agent quoting it) are listed here with their quotes. A file's
 * threads on a PDF's pages are drawn on those pages for the version on screen (./PdfThreads.tsx); the ones
 * on any other version are listed here, under "On another version", never carried over by page number.
 * A trashed page shows none.
 */
export async function PageThreads({ pageId, kind, viewer, live, canComment, trashed }: { pageId: string; kind: PageKind; viewer: Viewer; live: boolean; canComment: boolean; trashed: boolean }) {
  if (live || trashed) return null;
  const db = getDb();
  const access = await commentAccess(db, { organisationId: viewer.organisationId, actor: { id: viewer.id, kind: "person" }, pageId });
  if (!access) return null;
  const threads = await threadViews(db, pageId, { kinds: kind === "file" ? ["page", "pdf-page"] : ["page", "text"] });
  const [latest] =
    kind === "file"
      ? await db.select({ number: versions.number }).from(versions).where(and(eq(versions.organisationId, viewer.organisationId), eq(versions.pageId, pageId))).orderBy(desc(versions.number)).limit(1)
      : [];
  return (
    <section className="lib-section lib-page-threads" aria-labelledby="page-comments">
      <h2 id="page-comments">Comments</h2>
      <PageThreadsList pageId={pageId} threads={threads} canComment={canComment} canModerate={access.canModerate} latestFileVersion={latest?.number ?? null} />
    </section>
  );
}
