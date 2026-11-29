/**
 * Deleting a type that still holds spaces (Settings, Space types; 0043): its spaces move to the type the admin names,
 * a link that type cannot hold ends (audited), and only then does the type go; a refusal part way changes nothing.
 */
import { and, eq, sql } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { getDb } from "@/lib/db/client";
import { audit, spaces } from "@/lib/db/schema";
import { seedOrg, seedPerson } from "@/lib/test/shell-factories";
import { TRASH_DAYS } from "@/lib/pages/queries";
import { deleteSpace, removeDeletedSpaces } from "./lifecycle";
import { moveSpacesAndDeleteType } from "./type-delete";
import { defineSpaceType, deleteSpaceType, listSpaceTypes, spaceTypeBy } from "./types";
import { createSpace } from "./write";

const db = () => getDb();

describe("deleting a type that holds spaces", () => {
  it("moves them to the type named, ends the links it cannot hold, then deletes the type", async () => {
    const org = await seedOrg();
    const ada = await seedPerson(org, { role: "admin", name: "Ada" });
    const bea = await seedPerson(org, { name: "Bea" });
    const apex = await createSpace(db(), ada, { name: "Apex", type: "clients", linkedRecordId: "cmp_apex" });
    const lumen = await createSpace(db(), ada, { name: "Lumen", type: "clients" });
    await expect(moveSpacesAndDeleteType(db(), bea, "clients", "team")).rejects.toThrow(/Only a manager/);
    await expect(moveSpacesAndDeleteType(db(), ada, "clients", "clients")).rejects.toThrow(/another type/);

    expect(await moveSpacesAndDeleteType(db(), ada, "clients", "team")).toEqual({ moved: 2, unlinked: 1 });
    const team = (await spaceTypeBy(db(), org.id, { key: "team" }))!;
    const rows = await db().select({ id: spaces.id, typeId: spaces.typeId, linked: spaces.linkedRecordId }).from(spaces).where(eq(spaces.organisationId, org.id));
    expect(rows.filter((r) => r.id === apex.id || r.id === lumen.id).map((r) => [r.typeId, r.linked])).toEqual([
      [team.id, null],
      [team.id, null],
    ]);
    expect((await listSpaceTypes(db(), org.id)).map((t) => t.key)).toEqual(["team"]);
    const said = await db().select({ action: audit.action }).from(audit).where(and(eq(audit.organisationId, org.id), eq(audit.subjectId, apex.id)));
    expect(said.map((a) => a.action)).toEqual(expect.arrayContaining(["space.unlinked", "space.type"]));
  });

  it("changes nothing, its links included, when the move is refused", async () => {
    const org = await seedOrg();
    const ada = await seedPerson(org, { role: "admin", name: "Ada" });
    await createSpace(db(), ada, { name: "Apex", type: "clients", linkedRecordId: "cmp_apex" });
    await defineSpaceType(db(), ada, { singular: "Deal", plural: "Deals", link: { app: "fennec", recordType: "deal" } });
    await expect(moveSpacesAndDeleteType(db(), ada, "clients", "nowhere")).rejects.toThrow(/no space type nowhere/);
    expect((await listSpaceTypes(db(), org.id)).map((t) => [t.key, t.spaces])).toEqual([["team", 0], ["clients", 1], ["deals", 0]]);
    const [still] = await db().select({ linked: spaces.linkedRecordId }).from(spaces).where(eq(spaces.organisationId, org.id));
    expect(still!.linked).toBe("cmp_apex");
  });

  it("is not held up by a space that was removed for good: what is left of it is not counted, and passes to another type", async () => {
    const org = await seedOrg();
    const ada = await seedPerson(org, { role: "admin", name: "Ada" });
    const gone = await createSpace(db(), ada, { name: "Gone", type: "clients" });
    const waiting = await createSpace(db(), ada, { name: "Waiting", type: "clients" });
    await deleteSpace(db(), ada, gone.id, "Gone");
    await db().execute(sql`UPDATE spaces SET deleted_at = now() - make_interval(days => ${TRASH_DAYS + 1}) WHERE id = ${gone.id}`);
    expect((await removeDeletedSpaces(db())).removed).toEqual([gone.id]);

    // The type holds one space, not two: the removed one is no space of anyone's.
    expect((await listSpaceTypes(db(), org.id)).find((t) => t.key === "clients")!.spaces).toBe(1);
    await expect(deleteSpaceType(db(), ada, "clients")).rejects.toThrow(/Clients holds 1 space:/);
    // A space deleted and still restorable is one it holds, as before.
    await deleteSpace(db(), ada, waiting.id, "Waiting");
    await expect(deleteSpaceType(db(), ada, "clients")).rejects.toThrow(/Clients holds 1 space:/);

    // Moving what it holds takes the restorable one and leaves the removed row out of the count.
    expect(await moveSpacesAndDeleteType(db(), ada, "clients", "team")).toEqual({ moved: 1, unlinked: 0 });
    expect((await listSpaceTypes(db(), org.id)).map((t) => [t.key, t.spaces])).toEqual([["team", 1]]);
    const team = (await spaceTypeBy(db(), org.id, { key: "team" }))!;
    const [left] = await db().select({ typeId: spaces.typeId, removedAt: spaces.removedAt }).from(spaces).where(eq(spaces.id, gone.id));
    expect(left).toMatchObject({ typeId: team.id });
    expect(left!.removedAt).toBeInstanceOf(Date);
    const [said] = await db().select({ detail: audit.detail }).from(audit).where(and(eq(audit.organisationId, org.id), eq(audit.action, "space_type.delete")));
    expect(said!.detail).toMatchObject({ key: "clients", removedSpaces: 1, passedTo: "team" });
  });

  it("deletes a type whose only space was removed for good, outright, the organisation's only type included", async () => {
    const org = await seedOrg();
    const ada = await seedPerson(org, { role: "admin", name: "Ada" });
    const gone = await createSpace(db(), ada, { name: "Gone", type: "clients" });
    await deleteSpace(db(), ada, gone.id, "Gone");
    await db().execute(sql`UPDATE spaces SET deleted_at = now() - make_interval(days => ${TRASH_DAYS + 1}) WHERE id = ${gone.id}`);
    await removeDeletedSpaces(db());
    await deleteSpaceType(db(), ada, "team");
    // The only type left, with the record of a removed space still under it: it goes, and that record names no type.
    await deleteSpaceType(db(), ada, "clients");
    expect(await listSpaceTypes(db(), org.id)).toEqual([]);
    expect(await db().execute(sql`SELECT type_id, removed_at IS NOT NULL AS removed FROM spaces WHERE id = ${gone.id}`)).toMatchObject([{ type_id: null, removed: true }]);
    const [said] = (await db().execute(sql`SELECT detail FROM audit WHERE organisation_id = ${org.id} AND action = 'space_type.delete' ORDER BY created_at DESC LIMIT 1`)) as unknown as Array<{ detail: Record<string, unknown> }>;
    expect(said!.detail).toMatchObject({ key: "clients", removedSpaces: 1, passedTo: null });
    // A space that is not removed still names a type, or is personal: the rule holds for every live row.
    await defineSpaceType(db(), ada, { singular: "Project", plural: "Projects" });
    const live = await createSpace(db(), ada, { name: "Live", type: "projects" });
    await expect(db().execute(sql`UPDATE spaces SET type_id = NULL WHERE id = ${live.id}`)).rejects.toThrow();
    expect((await listSpaceTypes(db(), org.id)).map((t) => [t.key, t.spaces])).toEqual([["projects", 1]]);
  });
});
