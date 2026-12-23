import { and, eq, inArray, isNull } from "drizzle-orm";
import type { DbOrTx } from "@/lib/db/client";
import { pages, spaces } from "@/lib/db/schema";
import { readableSpace, type Viewer } from "@/lib/spaces/access";

/**
 * A template is never a space's instructions, though it may carry the key so that its copy becomes them. A
 * type's page the viewer cannot read is never named.
 */
export const INSTRUCTIONS_KEY = "instructions";

export interface InstructionsPage {
  page_id: string;
  title: string;
  /** Whose it is: the space's own page, or its type's, which every space of the type without one follows. */
  from: "space" | "type";
}

/** The caller passes only spaces its viewer reads. */
export async function instructionsPages(db: DbOrTx, viewer: Viewer, among: ReadonlyArray<{ id: string; type: { instructionsTemplateId: string | null } | null }>): Promise<Map<string, InstructionsPage>> {
  if (!among.length) return new Map();
  const rows = await db
    .select({ spaceId: pages.spaceId, id: pages.id, title: pages.title })
    .from(pages)
    .where(and(inArray(pages.spaceId, among.map((s) => s.id)), eq(pages.key, INSTRUCTIONS_KEY), isNull(pages.trashedAt), isNull(pages.templateScope)));
  const out = new Map<string, InstructionsPage>(rows.map((r) => [r.spaceId, { page_id: r.id, title: r.title, from: "space" }]));
  const wanted = [...new Set(among.flatMap((s) => (!out.has(s.id) && s.type?.instructionsTemplateId ? [s.type.instructionsTemplateId] : [])))];
  if (!wanted.length) return out;
  const typePages = new Map(
    (
      await db
        .select({ id: pages.id, title: pages.title })
        .from(pages)
        .innerJoin(spaces, eq(spaces.id, pages.spaceId))
        .where(and(inArray(pages.id, wanted), eq(pages.templateScope, "organisation"), isNull(pages.trashedAt), readableSpace(viewer)))
    ).map((p) => [p.id, p]),
  );
  for (const s of among) {
    const page = !out.has(s.id) && s.type?.instructionsTemplateId ? typePages.get(s.type.instructionsTemplateId) : undefined;
    if (page) out.set(s.id, { page_id: page.id, title: page.title, from: "type" });
  }
  return out;
}
