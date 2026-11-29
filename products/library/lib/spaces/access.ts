import { and, asc, eq, inArray, isNotNull, isNull, or, sql, type SQL } from "drizzle-orm";
import { spaceRightFor, spaceRightIncludes, visibleVisibilitiesFor, type Role, type SpaceRight, type Visibility } from "@codefox/shared/access";
import type { DbOrTx } from "@/lib/db/client";
import { spaceMembers, spaces, spaceTypes, type SpaceKind } from "@/lib/db/schema";
import { mirroredRefusal, spaceMirrorPlace } from "@/lib/mirror/source";
import type { SpaceLook } from "./look";
import { spaceOfOldSlug } from "./slug";
import { fennecCompanyOf, rightWithType, typeColumns, typeOf, type SpaceType } from "./types";

/**
 * Who may read a space, as SQL, so a space the viewer cannot read is never counted, listed, named or
 * linked (§7.5): every read of a space, a page, a favourite or a visit joins through `readableSpace`.
 * The rule is the suite's: the organisation always, then the ladder
 * (`visibleVisibilitiesFor`: `private` is never on it, for anyone, admins included) or the viewer's own
 * `space_members` row. What they may do there is `spaceRightFor` over the same two facts, raised for an agent identity
 * by its space's type (`rightWithType`, 0049).
 *
 * A deleted space (0094, ./lifecycle.ts) is read by nobody: `readableSpace` leaves it out, so everything that joins
 * through it answers as for a space that never was. An archived one is still read (its pages open by their address,
 * read only), but it is not browsed: every list, search, graph and feed asks `activeSpace` instead, and the edit
 * right is refused there (`canEditPages`, `requireSpaceRight`).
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

/** A space the viewer reads that is not archived: what a list, a search, the graph and a feed show (0094). */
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

/**
 * A `SpaceView`'s columns, for a select that also takes `type: typeColumns`, left-joins `spaceTypes` on
 * `spaceTypeJoin` and builds the view with `spaceViewOf` (`getPage` reads its page's space this way too).
 */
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
 * A personal space that is someone else's: another person's is never read at all (it is private, with one row), so in
 * practice this is an agent's, which the agent's owner manages beside it. The owner may
 * open it (All spaces lists it, and its address works), but it is the agent's own place, not one of the viewer's:
 * it is not drawn in their sidebar, and it is never offered where a room chooses a space or a page.
 * A rule about what is offered, never about what may be read: nothing here widens or narrows `readableSpace`.
 */
export const anothersPersonal = (space: { kind: SpaceKind | string; ownerId: string | null }, viewer: Pick<Viewer, "id">): boolean => space.kind === "personal" && space.ownerId !== viewer.id;

/** The same, as SQL over the `spaces` row being read: true for a personal space whose owner is not the viewer. */
export const anothersPersonalSql = (viewer: Pick<Viewer, "id">): SQL => sql`(${spaces.kind} = 'personal' and ${spaces.ownerId} is distinct from ${viewer.id})`;

/** Personal first, then by the type's place in the sidebar (0043), then by name. */
const SPACE_ORDER = [sql`(${spaces.kind} <> 'personal')`, asc(spaceTypes.position), asc(spaceTypes.key), asc(spaces.name)];

/**
 * Every space the viewer can read that is not archived: their personal space first, then each type's in its order.
 * `archived: "only"` answers the archived ones instead (the Archived view), which no sidebar, picker or list shows.
 */
export async function listSpaces(db: DbOrTx, viewer: Viewer, opts: { archived?: "only" } = {}): Promise<SpaceView[]> {
  const where = opts.archived === "only" ? and(readableSpace(viewer), isNotNull(spaces.archivedAt))! : activeSpace(viewer);
  const rows = await listRows(db, viewer, where).orderBy(...SPACE_ORDER);
  return rows.map(({ type, ...r }) => spaceViewOf(viewer, r, type));
}

/**
 * One space by its slug or id, or null when it is missing, deleted or the viewer cannot read it (the same answer).
 * An address the space had before its managers changed it (0094) still finds it: the view carries the address it has
 * now, so a screen that was asked by the old one can send the person on (`view.slug` differs from what was asked).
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

/**
 * Whether the viewer may change pages here: the edit right, in a space that is not a mirror. A
 * mirrored space's pages are edited in git (§5.7); its managers manage who reads it, and nothing else.
 */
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

/** The space, if the viewer holds at least `needed` there; a space they cannot read is not found. */
export async function requireSpaceRight(db: DbOrTx, viewer: Viewer, spaceId: string, needed: SpaceRight): Promise<SpaceView> {
  const space = await getSpace(db, viewer, { id: spaceId });
  if (!space) throw new NotFoundError("space");
  if (needed !== "read" && space.archivedAt) throw new ArchivedError(archivedRefusal(space.name));
  if (needed === "edit" && space.kind === "mirrored") throw new MirroredError(mirroredRefusal(await spaceMirrorPlace(db, space.id)));
  if (!spaceRightIncludes(space.right, needed)) throw new Error(needed === "manage" ? "Only the people managing this space can change it." : "You can read this space but not edit it.");
  return space;
}
