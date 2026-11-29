/**
 * A starting template per space type (build phase release 5, item 5; design §7.2, §8.1; 0062): a type may name one
 * organisation template, and every new space of the type starts from it, its pages and folders copied, keys carried
 * where free (`fillFromTemplate`, lib/templates/copy.ts). A space that exists gets what is missing through an admin's
 * action, which adds pages by key (else by title, in the place each goes) and never moves, renames or rewrites one.
 *
 * - **Which spaces start from it**: a space made on screen, over MCP (`create_space`, in the agent's session, so
 *   reverting the session takes the copies back) and by Fennec's company events. An import brings its own pages, and a
 *   mirrored space's are git's, so neither does. A space made another way starts empty and takes the admin's action.
 * - **As whom**: whoever made the space, or for a space the system made, the first person managing it. The copy is
 *   theirs, read under their rights: a template they cannot open is not copied, and the space starts empty, saying so.
 * - **A template that is gone** (in the trash, or no longer an organisation template) is treated as none.
 */
import { and, asc, eq, isNull } from "drizzle-orm";
import { getDb, type Db } from "@/lib/db/client";
import { pages, spaceMembers, spaces, users } from "@/lib/db/schema";
import { canEditPages, listSpaces, type Viewer } from "@/lib/spaces/access";
import { spaceTypeBy } from "@/lib/spaces/types";
import { fillFromTemplate } from "./copy";

export interface Started {
  template: { id: string; title: string };
  made: number;
  kept: number;
  /** Why nothing was copied, in a sentence for whoever made the space; absent when it was. */
  refused?: string;
}

/** The type's starting template, while it is a live organisation template; null for none. */
export async function startingTemplateOf(db: Db, organisationId: string, typeId: string | null): Promise<{ id: string; title: string } | null> {
  if (!typeId) return null;
  const type = await spaceTypeBy(db, organisationId, { id: typeId });
  if (!type?.startingTemplateId) return null;
  const [row] = await db
    .select({ id: pages.id, title: pages.title })
    .from(pages)
    .where(and(eq(pages.id, type.startingTemplateId), eq(pages.templateScope, "organisation"), isNull(pages.trashedAt)));
  return row ?? null;
}

/** The first person managing the space, active, as a viewer: who a space the system made is filled as. */
async function firstPersonManaging(db: Db, spaceId: string): Promise<Viewer | null> {
  const [m] = await db
    .select({ id: users.id, organisationId: users.organisationId, role: users.role })
    .from(spaceMembers)
    .innerJoin(users, and(eq(users.organisationId, spaceMembers.organisationId), eq(users.id, spaceMembers.userId)))
    .where(and(eq(spaceMembers.spaceId, spaceId), eq(spaceMembers.spaceRight, "manage"), eq(users.kind, "person"), isNull(users.deactivatedAt)))
    .orderBy(asc(spaceMembers.createdAt), asc(users.id))
    .limit(1);
  return m ? { ...m, kind: "person" } : null;
}

/**
 * A new space, started from its type's template; null when the type names none (or the space is mirrored, or a
 * personal one). Run after the space's own transaction commits. `by` is whoever made it; without it, the first person
 * managing it. Never throws for the copy: a refusal or a failure is answered in `refused`, and the space is left as it was.
 */
export async function startSpace(spaceId: string, by?: { viewer: Viewer; mcpSessionId?: string | null }, d: { db?: Db } = {}): Promise<Started | null> {
  const db = d.db ?? getDb();
  const [space] = await db.select({ organisationId: spaces.organisationId, kind: spaces.kind, typeId: spaces.typeId }).from(spaces).where(eq(spaces.id, spaceId));
  if (!space || space.kind !== "shared") return null;
  const template = await startingTemplateOf(db, space.organisationId, space.typeId);
  if (!template) return null;
  const viewer = by?.viewer ?? (await firstPersonManaging(db, spaceId));
  if (!viewer) return { template, made: 0, kept: 0, refused: "Nobody manages the space yet, so nothing was copied into it." };
  try {
    const done = await fillFromTemplate(viewer, { templateId: template.id, spaceId, mcpSessionId: by?.mcpSessionId ?? null }, { db });
    if (!done.ok) return { template, made: 0, kept: 0, refused: `It did not start from ${template.title}: ${done.message}` };
    return { template, made: done.made.length, kept: done.kept };
  } catch (err) {
    // The space is made: a copy that fails leaves it empty, and says so, rather than saying the space was not made.
    console.error(`[templates] space ${spaceId} did not start from ${template.id}:`, err);
    return { template, made: 0, kept: 0, refused: `It did not start from ${template.title}: the copy failed. A manager can add its pages on the type's settings.` };
  }
}

export interface TypeFill {
  template: { id: string; title: string } | null;
  /** The spaces of the type the admin may edit, each with what was added to it. */
  filled: Array<{ id: string; slug: string; name: string; made: string[]; kept: number; refused?: string }>;
  /** Spaces of the type the admin cannot edit, counted only (§7.5: a space they cannot read is never named). */
  skipped: number;
}

/**
 * An admin's "add what is missing" for every space of a type (Settings, Space types): each space of the type they may
 * edit is filled from its starting template (`fillFromTemplate`), adding the pages it lacks and leaving every page it
 * has where it is and as it is. A space they cannot edit is left as it is, and counted.
 */
export async function fillSpacesOfType(db: Db, viewer: Viewer, typeKey: string): Promise<TypeFill> {
  if (viewer.role !== "admin" || viewer.kind === "agent") throw new Error("Only a manager adds a starting template's pages to existing spaces.");
  const type = await spaceTypeBy(db, viewer.organisationId, { key: typeKey });
  if (!type) throw new Error("There is no such space type here.");
  const template = await startingTemplateOf(db, viewer.organisationId, type.id);
  if (!template) return { template: null, filled: [], skipped: 0 };
  const all = await db.select({ id: spaces.id }).from(spaces).where(and(eq(spaces.organisationId, viewer.organisationId), eq(spaces.typeId, type.id), eq(spaces.kind, "shared")));
  const mine = (await listSpaces(db, viewer)).filter((s) => s.type?.id === type.id && s.kind === "shared" && canEditPages(s));
  const filled: TypeFill["filled"] = [];
  for (const s of mine) {
    const done = await fillFromTemplate(viewer, { templateId: template.id, spaceId: s.id }, { db });
    filled.push({ id: s.id, slug: s.slug, name: s.name, ...(done.ok ? { made: done.made.map((m) => m.title), kept: done.kept } : { made: [], kept: 0, refused: done.message }) });
  }
  return { template, filled, skipped: all.length - mine.length };
}
