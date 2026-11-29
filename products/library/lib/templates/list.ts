/**
 * Which templates a person is offered (design §7.2, §7.5). Every read joins through
 * `readableSpace`, so a template in a space the viewer cannot read is never listed, named or counted,
 * and a template in the trash is not offered. Each is a page someone here marked, the starters a fresh install makes
 * among them (lib/templates/starters.ts).
 */
import { and, asc, eq, isNotNull, isNull, ne, type SQL } from "drizzle-orm";
import type { DbOrTx } from "@/lib/db/client";
import { pages, spaces, type PageKind, type TemplateScope } from "@/lib/db/schema";
import { activeSpace, getSpace, readableSpace, type Viewer } from "@/lib/spaces/access";

export interface TemplateListing {
  id: string;
  title: string;
  kind: PageKind;
  scope: TemplateScope;
  spaceId: string;
  spaceName: string;
}

const columns = { id: pages.id, title: pages.title, kind: pages.kind, scope: pages.templateScope, spaceId: spaces.id, spaceName: spaces.name };
const listed = (rows: Array<Omit<TemplateListing, "scope"> & { scope: TemplateScope | null }>) => rows.map((r) => ({ ...r, scope: r.scope! }));

const inSpace = async (db: DbOrTx, organisationId: string, spaceId: string, readable?: SQL) =>
  listed(
    await db
      .select(columns)
      .from(pages)
      .innerJoin(spaces, eq(spaces.id, pages.spaceId))
      .where(and(eq(pages.organisationId, organisationId), eq(pages.spaceId, spaceId), isNotNull(pages.templateScope), isNull(pages.trashedAt), readable))
      .orderBy(asc(pages.title), asc(pages.id)),
  );

/** A readable space's own templates, whomever each is for, by title. Empty for a space the viewer cannot read. */
export function spaceTemplates(db: DbOrTx, viewer: Viewer, spaceId: string): Promise<TemplateListing[]> {
  return inSpace(db, viewer.organisationId, spaceId, readableSpace(viewer));
}

/** The same for a screen that has already decided its person reads the space (its settings). */
export function templatesOfSpace(db: DbOrTx, organisationId: string, spaceId: string): Promise<TemplateListing[]> {
  return inSpace(db, organisationId, spaceId);
}

/** The organisation's templates the viewer can read, wherever each lives: Settings, Templates, and every space that offers them. */
export async function organisationTemplates(db: DbOrTx, viewer: Viewer, opts: { outside?: string } = {}): Promise<TemplateListing[]> {
  const rows = await db
    .select(columns)
    .from(pages)
    .innerJoin(spaces, eq(spaces.id, pages.spaceId))
    .where(and(eq(pages.templateScope, "organisation"), isNull(pages.trashedAt), activeSpace(viewer), opts.outside ? ne(pages.spaceId, opts.outside) : undefined))
    .orderBy(asc(pages.title), asc(pages.id));
  return listed(rows);
}

export interface Offered {
  /** The space's own templates. */
  own: TemplateListing[];
  /** The organisation's from other spaces, where the space offers them; empty where it does not. */
  organisation: TemplateListing[];
}

/** What "New from template" offers in a space: its own, and the organisation's where its managers allow. Null for a space the viewer cannot read. */
export async function templatesFor(db: DbOrTx, viewer: Viewer, spaceId: string): Promise<Offered | null> {
  if (!(await getSpace(db, viewer, { id: spaceId }))) return null;
  const [space] = await db.select({ offers: spaces.offerOrganisationTemplates }).from(spaces).where(eq(spaces.id, spaceId));
  const [own, organisation] = await Promise.all([spaceTemplates(db, viewer, spaceId), space!.offers ? organisationTemplates(db, viewer, { outside: spaceId }) : Promise.resolve([])]);
  return { own, organisation };
}
