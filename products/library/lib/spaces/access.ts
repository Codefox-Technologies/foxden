import { and, asc, eq, inArray, isNotNull, isNull, or, sql, type SQL } from "drizzle-orm";
import { spaceRightFor, spaceRightIncludes, visibleVisibilitiesFor, type Role, type SpaceRight, type Visibility } from "@codefox/shared/access";
import type { DbOrTx } from "@/lib/db/client";
import { spaceMembers, spaces, spaceTypes, type SpaceKind } from "@/lib/db/schema";
import { mirroredRefusal, spaceMirrorPlace } from "@/lib/mirror/source";
import type { SpaceLook } from "./look";
import { spaceOfOldSlug } from "./slug";
import { fennecCompanyOf, rightWithType, typeColumns, typeOf, type SpaceType } from "./types";

/**
 * Every read of a space, a page, a favourite or a visit must join through `readableSpace`, so one the
 * viewer cannot read is never counted, listed, named or linked. `private` is its members' alone, admins
 * included. A deleted space is read by nobody. An archived one is still read by address, but every list,
 * search and feed asks `activeSpace` instead, and the edit right is refused there.
 */
export interface Viewer {
  id: string;
  organisationId: string;
  role: Role;
  /** An agent identity's MCP calls say so (`viewerOf`); absent, the viewer is a person, as on every screen. */
  kind?: "person" | "agent";
}

export function readableSpace(viewer: Viewer): SQL {
  return and(
    eq(spaces.organisationId, viewer.organisationId),
    isNull(spaces.deletedAt),
    or(
      inArray(spaces.visibility, visibleVisibilitiesFor(viewer)),
      sql`exists (select 1 from ${spaceMembers} where ${spaceMembers.spaceId} = ${spaces.id} and ${spaceMembers.userId} = ${viewer.id})`,
    ),
  )!;
}

/** A space the viewer reads that is not archived: what a list, a search and a feed show (0094). */
export function activeSpace(viewer: Viewer): SQL {
  return and(readableSpace(viewer), isNull(spaces.archivedAt))!;
}

/** The viewer's own `space_members` right in the space row being read, or NULL. */
export const memberRightOf = (viewer: Viewer) =>
  sql<string | null>`(select ${spaceMembers.spaceRight} from ${spaceMembers} where ${spaceMembers.spaceId} = ${spaces.id} and ${spaceMembers.userId} = ${viewer.id})`;

export interface SpaceView {
  id: string;
  slug: string;
  name: string;
  /** The mechanism: personal, shared or mirrored (0043). What kind of space it is to the organisation is `type`. */
  kind: SpaceKind;
  /** Its type (0043): names, sidebar, look, link and capabilities; null only for a personal space. */
  type: SpaceType | null;
  visibility: Visibility;
  aiWritesDirectly: boolean;
  /** A personal space's owner (a person, or an agent whose owner manages it beside it); null for any other kind. */
  ownerId: string | null;
  /** The record its type links to (a Fennec company, a Fennec deal), when it names one. */
  linkedRecordId: string | null;
  /** The Fennec company it is for: `linkedRecordId`, when its type links Fennec companies (`fennecCompanyOf`). */
  fennecCompanyId: string | null;
  /** Its own look, each part a manager's (`markOf` in ./look decides what a row draws). */
  look: SpaceLook;
  /** What the viewer may do here; never null for a space they can see. In an archived space (0094) it is `read` for everyone. */
  right: SpaceRight;
  /** The right they hold whatever its state: `right`, except in an archived space, whose managers still restore or delete it by this. */
  heldRight: SpaceRight;
  /** When its managers archived it (0094): it is read only and out of every list until they restore it; null otherwise. */
  archivedAt: Date | null;
}

const logoOf = (source: "upload" | "record") =>
  sql<string | null>`(select sha256 from space_logos l where l.space_id = ${spaces.id} and l.source = ${source})`;

export const spaceViewColumns = (viewer: Viewer) => ({
  id: spaces.id,
  slug: spaces.slug,
  name: spaces.name,
  kind: spaces.kind,
  visibility: spaces.visibility,
  aiWritesDirectly: spaces.aiWritesDirectly,
  ownerId: spaces.ownerId,
  linkedRecordId: spaces.linkedRecordId,
  icon: spaces.icon,
  emoji: spaces.emoji,
  hue: spaces.hue,
  archivedAt: spaces.archivedAt,
  logo: logoOf("upload"),
  recordLogo: logoOf("record"),
  memberRight: memberRightOf(viewer),
});
export const spaceTypeJoin = eq(spaceTypes.id, spaces.typeId);

type ViewRow = Awaited<ReturnType<typeof listRows>>[number];
const listRows = (db: DbOrTx, viewer: Viewer, where: SQL) =>
  db
    .select({ ...spaceViewColumns(viewer), type: typeColumns })
    .from(spaces)
    .leftJoin(spaceTypes, spaceTypeJoin)
    .where(where);

/** The view from `spaceViewColumns`' row and its type's (`typeColumns`, null or all-null for a personal space). */
export function spaceViewOf(viewer: Viewer, row: Omit<ViewRow, "type">, typeRow: ViewRow["type"]): SpaceView {
  const { memberRight, icon, emoji, hue, logo, recordLogo, ...space } = row;
  const type = typeOf(typeRow);
  const heldRight = rightWithType(spaceRightFor({ visibility: space.visibility, memberRight }, viewer), { kind: space.kind, type, memberRight }, viewer)!;
  return {
    ...space,
    type,
    fennecCompanyId: fennecCompanyOf({ type, linkedRecordId: space.linkedRecordId }),
    look: { icon, emoji, hue, logo, recordLogo },
    right: space.archivedAt ? "read" : heldRight,
    heldRight,
  };
}

/**
 * In practice an agent's, which its owner manages beside it. It is never drawn in the owner's sidebar nor
 * offered where a room chooses a space. A rule about what is offered, never about what may be read.
 */
export const anothersPersonal = (space: { kind: SpaceKind | string; ownerId: string | null }, viewer: Pick<Viewer, "id">): boolean => space.kind === "personal" && space.ownerId !== viewer.id;

/** The same, as SQL over the `spaces` row being read: true for a personal space whose owner is not the viewer. */
export const anothersPersonalSql = (viewer: Pick<Viewer, "id">): SQL => sql`(${spaces.kind} = 'personal' and ${spaces.ownerId} is distinct from ${viewer.id})`;

/** Personal first, then by the type's place in the sidebar (0043), then by name. */
const SPACE_ORDER = [sql`(${spaces.kind} <> 'personal')`, asc(spaceTypes.position), asc(spaceTypes.key), asc(spaces.name)];

export async function listSpaces(db: DbOrTx, viewer: Viewer, opts: { archived?: "only" } = {}): Promise<SpaceView[]> {
  const where = opts.archived === "only" ? and(readableSpace(viewer), isNotNull(spaces.archivedAt))! : activeSpace(viewer);
  const rows = await listRows(db, viewer, where).orderBy(...SPACE_ORDER);
  return rows.map(({ type, ...r }) => spaceViewOf(viewer, r, type));
}

/**
 * Null when missing, deleted or unreadable: the same answer. An old address still finds it, and
 * `view.slug` is the one it has now.
 */
export async function getSpace(db: DbOrTx, viewer: Viewer, by: { slug: string } | { id: string }): Promise<SpaceView | null> {
  const one = async (key: SQL) => (await listRows(db, viewer, and(key, readableSpace(viewer))!).limit(1))[0];
  let row = await one("slug" in by ? eq(spaces.slug, by.slug) : eq(spaces.id, by.id));
  if (!row && "slug" in by) {
    const was = await spaceOfOldSlug(db, viewer.organisationId, by.slug);
    if (was) row = await one(eq(spaces.id, was));
  }
  return row ? spaceViewOf(viewer, row, row.type) : null;
}

/** A mirrored space's pages are edited in git, so nobody changes them here. */
export function canEditPages(space: Pick<SpaceView, "kind" | "right"> & { archivedAt?: Date | null }): boolean {
  return space.kind !== "mirrored" && !space.archivedAt && spaceRightIncludes(space.right, "edit");
}

/** What a write to an archived space is told (0094): nothing in it changes until its managers restore it. */
export const archivedRefusal = (name?: string | null) =>
  `${name ? name : "This space"} is archived, so nothing in it can change. The people managing it can restore it, from its settings or from the Archived spaces list.`;

/** A refusal for a write to an archived space or a page in one (`archivedRefusal`). */
export class ArchivedError extends Error {}

/** A refusal for a write to a mirrored space or page, saying where it lives (`mirroredRefusal`). */
export class MirroredError extends Error {}

/** A refusal for a space or page the viewer cannot read, or that does not exist: one wording for both. */
export class NotFoundError extends Error {
  constructor(what: "page" | "space" = "page") {
    super(`That ${what} does not exist, or you cannot open it.`);
  }
}

/** A space they cannot read is not found. */
export async function requireSpaceRight(db: DbOrTx, viewer: Viewer, spaceId: string, needed: SpaceRight): Promise<SpaceView> {
  const space = await getSpace(db, viewer, { id: spaceId });
  if (!space) throw new NotFoundError("space");
  if (needed !== "read" && space.archivedAt) throw new ArchivedError(archivedRefusal(space.name));
  if (needed === "edit" && space.kind === "mirrored") throw new MirroredError(mirroredRefusal(await spaceMirrorPlace(db, space.id)));
  if (!spaceRightIncludes(space.right, needed)) throw new Error(needed === "manage" ? "Only the people managing this space can change it." : "You can read this space but not edit it.");
  return space;
}
