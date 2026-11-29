import { and, eq, inArray, isNull } from "drizzle-orm";
import type { DbOrTx } from "@/lib/db/client";
import { pages, spaces } from "@/lib/db/schema";
import { readableSpace, type Viewer } from "@/lib/spaces/access";

/**
 * A space's instructions for agents (build phase release 5, item 1; design §7.1): the role AGENTS.md plays in a
 * repository, kept as an ordinary page a person writes, found by the reserved key `instructions` (0047's keys). It says
 * how the space is organised and how its people want it kept; `describe_library` and `list_spaces` name it, and the
 * server's instructions tell an agent to read it before writing there. A template is never one, though a template may
 * carry the key so that its copy becomes one (the starter "Instructions for agents", lib/templates/starters.ts).
 *
 * A space with no page of its own follows its type's (0077, hardening H5): one organisation template an admin names on
 * the type, read for every space of it, so thirty spaces of one kind keep one set of rules and no copy is made in any.
 * The space's own page wins. A type's page the viewer cannot read (its space is not theirs to open) is never named.
 */
export const INSTRUCTIONS_KEY = "instructions";

export interface InstructionsPage {
  page_id: string;
  title: string;
  /** Whose it is: the space's own page, or its type's, which every space of the type without one follows. */
  from: "space" | "type";
}

/**
 * The instructions each space among `among` follows, by its id: its own page, else its type's while that is a live
 * organisation template in a space the viewer reads. The caller passes only spaces its viewer reads.
 */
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
