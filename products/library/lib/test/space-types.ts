import { and, eq } from "drizzle-orm";
import { getDb, type DbOrTx } from "@/lib/db/client";
import { spaceTypes, type LegacySpaceKind, type SpaceKind } from "@/lib/db/schema";
import { defaultForLegacyKind, isLegacyKind, makeDefaultType } from "@/lib/spaces/types";

/** What a test seed may say a space is: a legacy kind (mapped through its type), `mirrored`, or the mechanism itself. */
export type SeedKind = LegacySpaceKind | SpaceKind;

/**
 * `mirrored` and `shared` take the organisation's `team` type. A type the organisation lacks is made from
 * its default.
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
