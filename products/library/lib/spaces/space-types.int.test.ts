/**
 * Space types as configuration (0043): what an admin may define, and every capability a type decides, read where
 * the old code asked `kind === "client"`. A type never grants or narrows reading.
 */
import { and, eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { getDb } from "@/lib/db/client";
import { audit, rooms, spaceLogos, spaceMembers, spaces, spaceTypes } from "@/lib/db/schema";
import { outsideSharingAllowed } from "@/lib/shares/write";
import { recordVisit } from "@/lib/pages/personal";
import { createRoom, spacesForRooms } from "@/lib/rooms/rooms";
import { PNG } from "@/lib/test/pdf";
import { seedOrg, seedPage, seedPerson, seedSpace } from "@/lib/test/shell-factories";
import { getSpace, listSpaces } from "./access";
import { readRecordLogo, setSpaceLogo, spaceLogo } from "./logo";
import { pinSpace, spaceRecency } from "./pins";
import { defineSpaceType, deleteSpaceType, listSpaceTypes, setSpaceType, spaceTypeBy } from "./types";
import { createSpace, setAllowOutsideSharing, setSpaceLook } from "./write";

const db = () => getDb();

async function world() {
  const org = await seedOrg();
  const admin = await seedPerson(org, { role: "admin", name: "Ada Admin" });
  const member = await seedPerson(org, { name: "Bea Member" });
  return { org, admin, member };
}

describe("defining space types (a manager's)", () => {
  it("makes a type with its key from the plural, changes only what is given, and audits each", async () => {
    const { org, admin, member } = await world();
    await expect(defineSpaceType(db(), member, { singular: "Matter", plural: "Matters" })).rejects.toThrow(/Only a manager/);
    const made = await defineSpaceType(db(), admin, { singular: "Matter", plural: "Matters", look: "emoji", emoji: "⚖️", railCap: 4, columns: ["updated", "record"] });
    expect(made).toMatchObject({ created: true, type: { key: "matters", singular: "Matter", plural: "Matters", look: "emoji", emoji: "⚖️", icon: null, railCap: 4, position: 3, columns: ["record", "updated"], legacyKind: null, link: null } });
    const changed = await defineSpaceType(db(), admin, { key: "matters", plural: "Cases", look: "icon" });
    expect(changed).toMatchObject({ created: false, type: { key: "matters", singular: "Matter", plural: "Cases", look: "icon", icon: "shelf", emoji: null, railCap: 4 } });
    expect((await listSpaceTypes(db(), org.id)).map((t) => [t.key, t.plural, t.spaces])).toEqual([["team", "Team spaces", 0], ["clients", "Clients", 0], ["matters", "Cases", 0]]);
    const rows = await db().select({ action: audit.action }).from(audit).where(and(eq(audit.organisationId, org.id), eq(audit.subjectKind, "space_type")));
    expect(rows.map((r) => r.action).sort()).toEqual(["space_type.create", "space_type.update"]);
  });

  it("refuses what a type cannot be: a bad name, cap, icon, emoji, column or link, and a second type per kind of record", async () => {
    const { admin } = await world();
    await expect(defineSpaceType(db(), admin, { singular: "", plural: "Things" })).rejects.toThrow(/1 to 40/);
    await expect(defineSpaceType(db(), admin, { singular: "Thing", plural: "Things", railCap: 0 })).rejects.toThrow(/1 to 50/);
    await expect(defineSpaceType(db(), admin, { singular: "Thing", plural: "Things", look: "icon", icon: "home" })).rejects.toThrow(/An icon is one of/);
    await expect(defineSpaceType(db(), admin, { singular: "Thing", plural: "Things", look: "emoji", emoji: "ab" })).rejects.toThrow(/one emoji/);
    await expect(defineSpaceType(db(), admin, { singular: "Thing", plural: "Things", columns: ["salary"] })).rejects.toThrow(/salary is not one/);
    await expect(defineSpaceType(db(), admin, { singular: "Thing", plural: "Things", link: { app: "fennec", recordType: "contact" } })).rejects.toThrow(/links to a fennec company or a fennec deal/);
    await expect(defineSpaceType(db(), admin, { singular: "Firm", plural: "Firms", link: { app: "fennec", recordType: "company" } })).rejects.toThrow(/Another type here already links/);
    await expect(defineSpaceType(db(), admin, { singular: "Team", plural: "Teams", key: "team" })).resolves.toMatchObject({ created: false });
    const deals = await defineSpaceType(db(), admin, { singular: "Deal", plural: "Deals", link: { app: "fennec", recordType: "deal" }, look: "face" });
    expect(deals.type.link).toEqual({ app: "fennec", recordType: "deal" });
  });

  it("will not change a link while any of the type's spaces is linked, nor delete a type that holds a space", async () => {
    const { org, admin } = await world();
    const apex = await createSpace(db(), admin, { name: "Apex", kind: "client", fennecCompanyId: "cmp_apex" });
    await expect(defineSpaceType(db(), admin, { key: "clients", link: null })).rejects.toThrow(/1 of this type's spaces are linked/);
    await expect(deleteSpaceType(db(), admin, "clients")).rejects.toThrow(/Clients holds 1 space: move it/);
    // Settings, Space types lists each type with what it holds (its subquery once read unqualified columns, and said 0).
    expect((await listSpaceTypes(db(), org.id)).map((t) => [t.key, t.spaces])).toEqual([["team", 0], ["clients", 1]]);
    // Moved to a type linking to no record: refused, since Fennec would make the company a second space.
    await expect(setSpaceType(db(), admin, apex.id, "team")).rejects.toThrow(/linked to a record that Team spaces does not link to/);
    await db().update(spaces).set({ linkedRecordId: null }).where(eq(spaces.id, apex.id));
    await setSpaceType(db(), admin, apex.id, "team");
    expect((await getSpace(db(), admin, { id: apex.id }))!.type!.key).toBe("team");
    await deleteSpaceType(db(), admin, "clients");
    expect((await listSpaceTypes(db(), org.id)).map((t) => t.key)).toEqual(["team"]);
    // With no Clients, "client" names no type, and the refusal says which there are.
    await expect(createSpace(db(), admin, { name: "Beta", kind: "client" })).rejects.toThrow(/no space type client here\. The types here are: team \(Team spaces\)/);
  });

  it("lets only a manager move a space to another type, never a personal one, and never changes who reads it", async () => {
    const { org, admin, member } = await world();
    const s = await seedSpace(org, { name: "Ops", visibility: "private", members: [[member.id, "manage"]] });
    await expect(setSpaceType(db(), member, s.id, "clients")).rejects.toThrow(/Only a manager/);
    await expect(setSpaceType(db(), admin, s.id, "nope")).rejects.toThrow(/no space type nope here\. The types are: team, clients/);
    await setSpaceType(db(), admin, s.id, "clients");
    expect((await getSpace(db(), member, { id: s.id }))!).toMatchObject({ kind: "shared", visibility: "private", type: { key: "clients" }, right: "manage" });
    // The admin cannot read the private space before or after: a type never grants reading.
    expect(await getSpace(db(), admin, { id: s.id })).toBeNull();
  });
});

describe("what a type decides", () => {
  it("lists personal first, then each type in its place, each by name", async () => {
    const { org, admin } = await world();
    await defineSpaceType(db(), admin, { singular: "Project", plural: "Projects", position: 0 });
    for (const [name, type] of [["Zeta", "team"], ["Alpha", "clients"], ["Mid", "projects"], ["Beta", "team"]] as const) await createSpace(db(), admin, { name, type, visibility: "org" });
    await seedSpace(org, { kind: "team", name: "Aardvark" }); // private and nobody's: never listed
    expect((await listSpaces(db(), admin)).map((s) => s.name)).toEqual(["Mid", "Beta", "Zeta", "Alpha"]);
  });

  it("rooms: only types that hold them, and a space of one party names who the room is for", async () => {
    const { admin } = await world();
    await defineSpaceType(db(), admin, { singular: "Archive", plural: "Archives", holdsRooms: false });
    const archive = await createSpace(db(), admin, { name: "Old work", type: "archives", visibility: "org" });
    const client = await createSpace(db(), admin, { name: "Apex Rigging", kind: "client" });
    const team = await createSpace(db(), admin, { name: "Sales", kind: "team" });
    expect((await spacesForRooms(db(), admin)).map((s) => s.name).sort()).toEqual(["Apex Rigging", "Sales"]);
    await expect(createRoom(db(), admin, { spaceId: archive.id, preset: "custom", name: "R", preparedFor: null })).rejects.toThrow(/Archives do not hold rooms/);
    const forClient = await createRoom(db(), admin, { spaceId: client.id, preset: "custom", name: "Deal room", preparedFor: null });
    const forTeam = await createRoom(db(), admin, { spaceId: team.id, preset: "custom", name: "Team room", preparedFor: null });
    const prepared = async (id: string) => (await db().select({ p: rooms.preparedFor }).from(rooms).where(eq(rooms.id, id)))[0]!.p;
    expect([await prepared(forClient), await prepared(forTeam)]).toEqual(["Apex Rigging", null]);
  });

  it("outside sharing: a type that does not allow it keeps every space's switch off", async () => {
    const { admin } = await world();
    await defineSpaceType(db(), admin, { singular: "Board", plural: "Boards", outsideSharing: false });
    const board = await createSpace(db(), admin, { name: "Board", type: "boards", visibility: "org" });
    await expect(setAllowOutsideSharing(db(), admin, board.id, true)).rejects.toThrow(/Boards are not shared outside/);
    await setAllowOutsideSharing(db(), admin, board.id, false);
    // Switched on before the type said no: the type wins.
    const team = await createSpace(db(), admin, { name: "Sales", kind: "team" });
    await setAllowOutsideSharing(db(), admin, team.id, true);
    expect(await outsideSharingAllowed(db(), team.id)).toBe(true);
    await defineSpaceType(db(), admin, { key: "team", outsideSharing: false });
    expect(await outsideSharingAllowed(db(), team.id)).toBe(false);
  });

  it("a record link only where the type has one, a type's default visibility, and a mirrored space only a manager's", async () => {
    const { admin, member } = await world();
    const team = await createSpace(db(), admin, { name: "Sales", kind: "team", linkedRecordId: "cmp_x" });
    expect((await getSpace(db(), admin, { id: team.id }))!).toMatchObject({ linkedRecordId: null, fennecCompanyId: null, visibility: "private" });
    const client = await createSpace(db(), admin, { name: "Apex", type: "clients", linkedRecordId: "cmp_apex" });
    expect((await getSpace(db(), admin, { id: client.id }))!).toMatchObject({ linkedRecordId: "cmp_apex", fennecCompanyId: "cmp_apex", visibility: "org" });
    await expect(createSpace(db(), member, { name: "Docs", type: "team", mirrored: true })).rejects.toThrow(/Only a manager makes a mirrored space/);
    const mirror = await createSpace(db(), admin, { name: "Docs", type: "team", mirrored: true });
    expect((await getSpace(db(), admin, { id: mirror.id }))!).toMatchObject({ kind: "mirrored", type: { key: "team" } });
  });
});

describe("a space's look", () => {
  it("is its managers': an icon or one emoji, a hue, each checked and audited", async () => {
    const { org, admin, member } = await world();
    const s = await seedSpace(org, { kind: "client", name: "Apex", members: [[member.id, "manage"]] });
    await expect(setSpaceLook(db(), admin, s.id, { icon: "matter" })).rejects.toThrow(/does not exist, or you cannot open it/);
    expect(await setSpaceLook(db(), member, s.id, { icon: "matter", hue: "rose" })).toMatchObject({ icon: "matter", emoji: null, hue: "rose" });
    expect(await setSpaceLook(db(), member, s.id, { emoji: "🏗️" })).toMatchObject({ icon: null, emoji: "🏗️", hue: "rose" });
    await expect(setSpaceLook(db(), member, s.id, { emoji: "two 🏗️" })).rejects.toThrow(/one emoji/);
    await expect(setSpaceLook(db(), member, s.id, { icon: "home" })).rejects.toThrow(/An icon is one of/);
    await expect(setSpaceLook(db(), member, s.id, { hue: "purple" })).rejects.toThrow(/A hue is one of/);
    expect(await setSpaceLook(db(), member, s.id, { emoji: null, hue: null })).toMatchObject({ icon: null, emoji: null, hue: null });
    expect((await db().select({ action: audit.action }).from(audit).where(and(eq(audit.subjectId, s.id), eq(audit.action, "space.look")))).length).toBe(3);
  });

  it("a logo: uploaded by a manager, checked by its bytes, served before the record's, and the record's dropped when Fennec has none", async () => {
    const { org, member } = await world();
    const s = await seedSpace(org, { kind: "client", name: "Apex", members: [[member.id, "manage"]] });
    const slug = (await getSpace(db(), member, { id: s.id }))!.slug;
    await expect(setSpaceLogo(db(), member, s.id, Buffer.from("<svg onload=alert(1)></svg>"))).rejects.toThrow(/PNG, JPEG or WebP/);
    const record = PNG;
    await db().insert(spaceLogos).values({ organisationId: org.id, spaceId: s.id, source: "record", bytes: record, type: "image/png", sha256: "c".repeat(64) });
    expect((await spaceLogo(db(), member, slug))!.sha256).toBe("c".repeat(64));
    const upload = Buffer.concat([PNG, Buffer.from("upload")]);
    await setSpaceLogo(db(), member, s.id, upload);
    const served = (await spaceLogo(db(), member, slug))!;
    expect([served.type, Buffer.compare(served.bytes, upload)]).toEqual(["image/png", 0]);
    expect((await getSpace(db(), member, { id: s.id }))!.look).toMatchObject({ logo: served.sha256, recordLogo: "c".repeat(64) });
    // Not linked to a company: the lane keeps no record logo.
    expect(await readRecordLogo(db(), org.id, s.id)).toBe("none");
    expect((await db().select().from(spaceLogos).where(eq(spaceLogos.spaceId, s.id))).map((l) => l.source)).toEqual(["upload"]);
    await setSpaceLogo(db(), member, s.id, null);
    expect(await spaceLogo(db(), member, slug)).toBeNull();
    expect(await spaceLogo(db(), await seedPerson(org), slug)).toBeNull();
  });
});

describe("pins and recent", () => {
  it("are each person's, on the server: a pin, the newest visit per space, and nothing about a space they cannot read", async () => {
    const { org, admin, member } = await world();
    const a = await seedSpace(org, { kind: "client", name: "Apex", visibility: "org" });
    const b = await seedSpace(org, { kind: "client", name: "Beta", visibility: "org" });
    const secret = await seedSpace(org, { kind: "client", name: "Secret", visibility: "private", members: [[member.id, "manage"]] });
    const page = await seedPage(org, b.id, { authorId: admin.id });
    await recordVisit(db(), member, page.id);
    await pinSpace(db(), member, a.id, true);
    await pinSpace(db(), member, a.id, true);
    await pinSpace(db(), member, secret.id, true);
    await expect(pinSpace(db(), admin, secret.id, true)).rejects.toThrow(/does not exist/);
    const mine = await spaceRecency(db(), member);
    expect([...mine.keys()].sort()).toEqual([a.id, b.id, secret.id].sort());
    expect(mine.get(a.id)).toMatchObject({ visitedAt: null });
    expect(mine.get(a.id)!.pinnedAt).toBeInstanceOf(Date);
    expect(mine.get(b.id)).toMatchObject({ pinnedAt: null });
    expect(mine.get(b.id)!.visitedAt).toBeInstanceOf(Date);
    // Taken out of the private space, its pin is never answered again.
    await db().delete(spaceMembers).where(eq(spaceMembers.spaceId, secret.id));
    expect((await spaceRecency(db(), member)).has(secret.id)).toBe(false);
    expect((await spaceRecency(db(), admin)).size).toBe(0);
    await pinSpace(db(), member, a.id, false);
    expect((await spaceRecency(db(), member)).has(a.id)).toBe(false);
  });
});

describe("the types a new organisation starts with", () => {
  it("are made once, when it is made, and never again over a manager's own", async () => {
    const { org, admin } = await world();
    expect((await listSpaceTypes(db(), org.id)).map((t) => t.key)).toEqual(["team", "clients"]);
    await db().delete(spaceTypes).where(and(eq(spaceTypes.organisationId, org.id), eq(spaceTypes.key, "clients")));
    // Nothing brings Clients back but an admin (or an archive's import, which says so).
    await createSpace(db(), admin, { name: "Sales", kind: "team" });
    expect(await spaceTypeBy(db(), org.id, { legacyKind: "client" })).toBeNull();
  });
});
