import { and, eq } from "drizzle-orm";
import { getDb, type DbOrTx } from "@/lib/db/client";
import { spaceTypes, type LegacySpaceKind, type SpaceKind } from "@/lib/db/schema";
import { defaultForLegacyKind, isLegacyKind, makeDefaultType } from "@/lib/spaces/types";

/** What a test seed may say a space is: a legacy kind (mapped through its type), `mirrored`, or the mechanism itself. */
export type SeedKind = LegacySpaceKind | SpaceKind;

/**
 * A test seed's `kind`, as the database holds it since 0043: the mechanism, and the type a legacy kind maps to (made
 * from its default when the organisation has none, so a seed that names `company` still works). `mirrored` and
 * `shared` take the organisation's `team` type, as 0043 gave mirrored spaces.
 */
export async function seedKind(organisationId: string, kind: SeedKind, db: DbOrTx = getDb()): Promise<{ kind: SpaceKind; typeId: string | null }> {
  if (kind === "personal") return { kind, typeId: null };
  const legacy: LegacySpaceKind = isLegacyKind(kind) ? kind : "team";
  const find = () => db.select({ id: spaceTypes.id }).from(spaceTypes).where(and(eq(spaceTypes.organisationId, organisationId), eq(spaceTypes.legacyKind, legacy)));
  let [type] = await find();
  if (!type) {
    await makeDefaultType(db, organisationId, defaultForLegacyKind(legacy));
    [type] = await find();
  }
  return { kind: kind === "mirrored" ? "mirrored" : "shared", typeId: type!.id };
}

/** The id of the type answering to a legacy kind in an organisation, for a test that asserts on a row. */
export async function typeIdOf(organisationId: string, legacy: LegacySpaceKind, db: DbOrTx = getDb()): Promise<string> {
  const [type] = await db.select({ id: spaceTypes.id }).from(spaceTypes).where(and(eq(spaceTypes.organisationId, organisationId), eq(spaceTypes.legacyKind, legacy)));
  if (!type) throw new Error(`test: ${organisationId} has no ${legacy} type`);
  return type.id;
}

/**
 * An organisation whose space types take AI edits as suggestions, as 0049 left every install already there (a fresh
 * one's types say write): for a test of where AI only proposes, unless a space's managers let it save at once.
 */
export async function aiSuggestsIn(organisationId: string, db: DbOrTx = getDb()): Promise<void> {
  await db.update(spaceTypes).set({ agents: "suggest" }).where(eq(spaceTypes.organisationId, organisationId));
}
