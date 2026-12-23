/**
 * An import brings its own pages and a mirrored space's are git's, so neither starts from a template. The
 * template is read under the rights of whoever made the space: one they cannot open is not copied.
 */
import { and, asc, eq, isNull } from "drizzle-orm";
import { getDb, type Db } from "@/lib/db/client";
import { pages, spaceMembers, spaces, users } from "@/lib/db/schema";
import { type Viewer } from "@/lib/spaces/access";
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
async function startingTemplateOf(db: Db, organisationId: string, typeId: string | null): Promise<{ id: string; title: string } | null> {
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
 * Run after the space's own transaction commits. Never throws for the copy: a refusal or a failure is
 * answered in `refused`.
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
    return { template, made: 0, kept: 0, refused: `It did not start from ${template.title}: the copy failed. Start its pages from the template, or ask an AI to.` };
  }
}

