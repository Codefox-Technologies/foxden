/**
 * Where a PDF came from (design §10's provenance): for each version of a file page the renderer made,
 * the page and version it was printed from, when, and by which renderer. History, the file's versions
 * and MCP's `read_page` say "made from <page>, version <n>". The source is named only to a viewer who
 * can open it; to anyone else it is "a page you cannot open", and a source removed from the trash since
 * keeps the title it had.
 */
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

/** "made from <page>, version <n>", as history and the file's versions word it. */
export function madeFromWords(m: MadeFrom): string {
  const where = m.state === "gone" ? `${m.title} (since removed)` : m.title;
  return `Made from ${where}, version ${m.version}`;
}
