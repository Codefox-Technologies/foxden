/** The source is named only to a viewer who can open it; to anyone else it is "a page you cannot open". */
import { and, eq, inArray, isNull } from "drizzle-orm";
import type { DbOrTx } from "@/lib/db/client";
import { pages, renders, spaces, versions, type RendererProvenance } from "@/lib/db/schema";
import { readableSpace, type Viewer } from "@/lib/spaces/access";

export interface MadeFrom {
  /** The source page, while it exists and the viewer can open it. */
  pageId: string | null;
  title: string;
  version: number;
  kind: "doc" | "artifact";
  /** The source is gone (removed from the trash), or the viewer cannot open it. */
  state: "here" | "gone" | "hidden";
  at: Date | null;
  renderer: RendererProvenance | null;
}

/** The PDFs among a page's versions (all of them, or those `numbers` names), by version number. */
export async function madeFrom(db: DbOrTx, viewer: Viewer, pageId: string, numbers?: number[]): Promise<Map<number, MadeFrom>> {
  const rows = await db
    .select({
      number: versions.number,
      sourcePageId: renders.sourcePageId,
      title: renders.sourceTitle,
      version: renders.sourceVersion,
      kind: renders.sourceKind,
      at: renders.finishedAt,
      renderer: renders.renderer,
    })
    .from(renders)
    .innerJoin(versions, eq(versions.id, renders.outputVersionId))
    .where(and(eq(renders.organisationId, viewer.organisationId), eq(versions.pageId, pageId), numbers ? inArray(versions.number, numbers) : undefined));
  if (!rows.length) return new Map();
  const ids = [...new Set(rows.map((r) => r.sourcePageId).filter((x): x is string => !!x))];
  const open = ids.length
    ? await db
        .select({ id: pages.id, title: pages.title })
        .from(pages)
        .innerJoin(spaces, eq(spaces.id, pages.spaceId))
        .where(and(inArray(pages.id, ids), isNull(pages.trashedAt), readableSpace(viewer)))
    : [];
  const titles = new Map(open.map((p) => [p.id, p.title]));
  return new Map(
    rows.map((r) => {
      const here = r.sourcePageId !== null && titles.has(r.sourcePageId);
      return [
        r.number,
        {
          pageId: here ? r.sourcePageId : null,
          title: here ? titles.get(r.sourcePageId!)! : r.sourcePageId === null ? r.title : "a page you cannot open",
          version: r.version,
          kind: r.kind,
          state: here ? "here" : r.sourcePageId === null ? "gone" : "hidden",
          at: r.at,
          renderer: r.renderer,
        },
      ];
    }),
  );
}
