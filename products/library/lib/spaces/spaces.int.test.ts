import { and, eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { SPACE_MEMBERSHIP_COPY } from "@codefox/shared/access";
import { getDb } from "@/lib/db/client";
import { audit, spaceMembers, spaces } from "@/lib/db/schema";
import { dbRefusal } from "@/lib/test/db-error";
import { seedOrg, seedPerson, seedSpace } from "@/lib/test/shell-factories";
import { ensurePersonalSpace } from "@/lib/auth/provision";
import { getSpace, listSpaces } from "./access";
import { spaceTypeBy } from "./types";
import { addMemberByEmail, createSpace, listMembers, MAX_SPACE_NAME, renameSpace, setAiWritesDirectly, setMemberRight, setSpaceVisibility } from "./write";
import { seedKind, typeIdOf } from "@/lib/test/space-types";

const db = () => getDb();

describe("who reads a space", () => {
  it("follows the ladder and the member rows: private is its members' alone, managers included", async () => {
    const org = await seedOrg();
    const admin = await seedPerson(org, { role: "admin" });
    const member = await seedPerson(org);
    const insider = await seedPerson(org);
    const everyone = await seedSpace(org, { visibility: "org" });
    const admins = await seedSpace(org, { visibility: "admins" });
    const secret = await seedSpace(org, { visibility: "private", members: [[insider.id, "read"]] });

    const ids = async (v: typeof admin) => (await listSpaces(db(), v)).map((s) => s.id).sort();
    expect(await ids(member)).toEqual([everyone.id]);
    expect(await ids(admin)).toEqual([everyone.id, admins.id].sort());
    expect(await ids(insider)).toEqual([everyone.id, secret.id].sort());
    expect(await getSpace(db(), admin, { id: secret.id })).toBeNull();
  });

  it("gives read from the ladder, and edit or manage only from a row", async () => {
    const org = await seedOrg();
    const reader = await seedPerson(org);
    const editor = await seedPerson(org);
    const space = await seedSpace(org, { visibility: "org", members: [[editor.id, "edit"]] });
    expect((await getSpace(db(), reader, { id: space.id }))!.right).toBe("read");
    expect((await getSpace(db(), editor, { id: space.id }))!.right).toBe("edit");
  });

  it("lets a manager of the organisation manage every space it reads with no row, and nothing in a private one", async () => {
    // Product owner: a client space Fennec made names one manager, and the others who manage Library
    // must still be able to fix who is in it.
    const org = await seedOrg();
    const admin = await seedPerson(org, { role: "admin" });
    const colleague = await seedPerson(org);
    const insider = await seedPerson(org);
    const client = await seedSpace(org, { visibility: "org", members: [[insider.id, "manage"]] });
    const admins = await seedSpace(org, { visibility: "admins", members: [[insider.id, "manage"]] });
    const secret = await seedSpace(org, { visibility: "private", members: [[insider.id, "manage"]] });

    expect((await getSpace(db(), admin, { id: client.id }))!.right).toBe("manage");
    expect((await getSpace(db(), admin, { id: admins.id }))!.right).toBe("manage");
    await setMemberRight(db(), admin, client.id, colleague.id, "edit");
    expect((await listMembers(db(), admin, client.id))!.find((m) => m.id === colleague.id)?.right).toBe("edit");

    // The attack: a manager of the organisation reaching into a space its members made private.
    expect(await getSpace(db(), admin, { id: secret.id })).toBeNull();
    await expect(setMemberRight(db(), admin, secret.id, colleague.id, "edit")).rejects.toThrow();
    await expect(setMemberRight(db(), admin, secret.id, admin.id, "manage")).rejects.toThrow();
    expect(await db().select().from(spaceMembers).where(eq(spaceMembers.spaceId, secret.id))).toHaveLength(1);
  });
});

describe("making a space", () => {
  it("makes its creator the first manager, through an ordinary row", async () => {
    const org = await seedOrg();
    const maker = await seedPerson(org);
    const { id, slug } = await createSpace(db(), maker, { name: "Sales Team", kind: "team", visibility: "private" });
    expect(slug).toMatch(/^sales-team-[a-z0-9]{4}$/); // always tailed: lib/spaces/slug-oracle.int.test.ts
    const [row] = await db().select().from(spaces).where(eq(spaces.id, id));
    expect(row).toMatchObject({ kind: "shared", typeId: await typeIdOf(org.id, "team"), visibility: "private", createdBy: maker.id, createdChannel: "editor", aiWritesDirectly: false, ownerId: null });
    expect(await listMembers(db(), maker, id)).toMatchObject([{ id: maker.id, right: "manage", status: "active", agent: false }]);

    const again = await createSpace(db(), maker, { name: "Sales Team", type: "clients", visibility: "org" });
    expect(again.slug).not.toBe(slug);
  });

  // Two team spaces could share a name, and were then two rows alike in the sidebar, "Write it in" and "Move it to".
  it("refuses a name another space of its type already has, made or renamed, and never confirms one the maker cannot open", async () => {
    const org = await seedOrg();
    const maker = await seedPerson(org);
    const other = await seedPerson(org);
    await createSpace(db(), maker, { name: "B-Second", kind: "team", visibility: "org" });
    await expect(createSpace(db(), maker, { name: "b-second ", kind: "team", visibility: "org" })).rejects.toThrow("There is already a space called b-second in Team spaces. Give this one a name of its own.");
    const { id } = await createSpace(db(), maker, { name: "B-Third", kind: "team", visibility: "org" });
    await expect(renameSpace(db(), maker, id, "B-SECOND")).rejects.toThrow(/already a space called B-SECOND/);
    expect(await renameSpace(db(), maker, id, "b-third")).toEqual({ name: "b-third" });
    await createSpace(db(), other, { name: "Hidden", kind: "team", visibility: "private" });
    await expect(createSpace(db(), maker, { name: "Hidden", kind: "team", visibility: "org" })).resolves.toMatchObject({ slug: expect.stringMatching(/^hidden-/) });
  });

  it("refuses a kind the shell does not make, a rung that is not one, and a blank name", async () => {
    const org = await seedOrg();
    const maker = await seedPerson(org);
    await expect(createSpace(db(), maker, { name: "x", kind: "personal", visibility: "private" })).rejects.toThrow(/no space type personal here\. The types here are: team \(Team spaces\), clients \(Clients\)/);
    await expect(createSpace(db(), maker, { name: "x", kind: "team", visibility: "everyone" })).rejects.toThrow(/who can see/);
    await expect(createSpace(db(), maker, { name: "  ", kind: "team", visibility: "org" })).rejects.toThrow(/name/);
  });

  it("makes a client space for at most one Fennec company, and only a client space names one", async () => {
    const org = await seedOrg();
    const maker = await seedPerson(org);
    const apex = await createSpace(db(), maker, { name: "Apex Rigging", kind: "client", visibility: "org", fennecCompanyId: "cmp_apex" });
    const [row] = await db().select().from(spaces).where(eq(spaces.id, apex.id));
    const clients = (await spaceTypeBy(db(), org.id, { legacyKind: "client" }))!;
    expect(row).toMatchObject({ kind: "shared", typeId: clients.id, visibility: "org", linkedRecordId: "cmp_apex" });
    await expect(createSpace(db(), maker, { name: "Apex again", kind: "client", visibility: "org", fennecCompanyId: "cmp_apex" })).rejects.toThrow(/already has a space in Clients/);
    // A team space ignores the field rather than carrying a company it is not for: its type links to nothing (0043).
    const team = await createSpace(db(), maker, { name: "Team", kind: "team", visibility: "org", fennecCompanyId: "cmp_apex" });
    expect((await db().select().from(spaces).where(eq(spaces.id, team.id)))[0]!.linkedRecordId).toBeNull();
    // ...and a personal space can carry no record at all.
    const personal = await ensurePersonalSpace(db(), maker);
    await expect(db().update(spaces).set({ linkedRecordId: "cmp_x" }).where(eq(spaces.id, personal))).rejects.toSatisfy(dbRefusal(/spaces_linked_record_shape/));
    // Another organisation's client space for the same company id is its own.
    const other = await seedOrg();
    await createSpace(db(), await seedPerson(other), { name: "Apex", kind: "client", visibility: "org", fennecCompanyId: "cmp_apex" });
  });
});

describe("a space's members and settings", () => {
  it("lets a manager add, change and remove people, and audits each change", async () => {
    const org = await seedOrg();
    const manager = await seedPerson(org);
    const colleague = await seedPerson(org);
    const { id } = await createSpace(db(), manager, { name: "Ops", kind: "team", visibility: "private" });

    await addMemberByEmail(db(), manager, id, colleague.email.toUpperCase(), "read");
    await setMemberRight(db(), manager, id, colleague.id, "edit");
    await setMemberRight(db(), manager, id, colleague.id, "edit"); // unchanged: no write, no audit
    expect((await listMembers(db(), manager, id))!.find((m) => m.id === colleague.id)!.right).toBe("edit");
    await setMemberRight(db(), manager, id, colleague.id, null);
    expect((await listMembers(db(), manager, id))!.map((m) => m.id)).toEqual([manager.id]);

    const trail = await db().select().from(audit).where(and(eq(audit.subjectId, id), eq(audit.action, "space.member_right")));
    expect(trail.map((a) => a.detail)).toEqual(
      expect.arrayContaining([
        { userId: colleague.id, from: null, to: "read" },
        { userId: colleague.id, from: "read", to: "edit" },
        { userId: colleague.id, from: "edit", to: null },
      ]),
    );
    expect(trail).toHaveLength(3);
  });

  it("never lets the last person managing a space step down, and an agent manager is no cover", async () => {
    const org = await seedOrg();
    const manager = await seedPerson(org);
    const agent = await seedPerson(org, { kind: "agent" });
    const { id } = await createSpace(db(), manager, { name: "Decks", kind: "team", visibility: "private" });
    await setMemberRight(db(), manager, id, agent.id, "manage");
    await expect(setMemberRight(db(), manager, id, manager.id, "edit")).rejects.toThrow(SPACE_MEMBERSHIP_COPY.lastHumanManager);
    await expect(setMemberRight(db(), manager, id, manager.id, null)).rejects.toThrow(SPACE_MEMBERSHIP_COPY.lastHumanManager);

    const second = await seedPerson(org);
    await setMemberRight(db(), manager, id, second.id, "manage");
    await setMemberRight(db(), manager, id, manager.id, "read");
    expect((await listMembers(db(), second, id))!.find((m) => m.id === manager.id)!.right).toBe("read");
  });

  it("refuses a non-manager, a person outside the organisation, and any change to a personal space", async () => {
    const org = await seedOrg();
    const manager = await seedPerson(org);
    const editor = await seedPerson(org);
    const { id } = await createSpace(db(), manager, { name: "Ops", kind: "team", visibility: "org" });
    await setMemberRight(db(), manager, id, editor.id, "edit");
    await expect(setMemberRight(db(), editor, id, editor.id, "manage")).rejects.toThrow(/managing this space/);
    await expect(setSpaceVisibility(db(), editor, id, "private")).rejects.toThrow(/managing this space/);

    const stranger = await seedPerson(await seedOrg());
    await expect(setMemberRight(db(), manager, id, stranger.id, "read")).rejects.toThrow(/Nobody in your organisation/);
    await expect(addMemberByEmail(db(), manager, id, stranger.email, "read")).rejects.toThrow(/Nobody in your organisation/);

    const personal = await seedSpace(org, { members: [[manager.id, "manage"]] });
    await db().update(spaces).set({ kind: "personal", typeId: null, ownerId: manager.id }).where(eq(spaces.id, personal.id));
    await expect(setMemberRight(db(), manager, personal.id, editor.id, "read")).rejects.toThrow(/personal space/);
  });

  it("changes the rung and AI writes directly, each audited once", async () => {
    const org = await seedOrg();
    const manager = await seedPerson(org);
    await seedKind(org.id, "company"); // an organisation 0043 found company spaces in
    const { id } = await createSpace(db(), manager, { name: "Wiki", kind: "company", visibility: "org" });
    await setSpaceVisibility(db(), manager, id, "admins");
    await setAiWritesDirectly(db(), manager, id, true);
    await setAiWritesDirectly(db(), manager, id, true);
    const [row] = await db().select().from(spaces).where(eq(spaces.id, id));
    expect(row).toMatchObject({ visibility: "admins", aiWritesDirectly: true });
    const actions = (await db().select().from(audit).where(eq(audit.subjectId, id))).map((a) => a.action).sort();
    expect(actions).toEqual(["space.ai_writes_directly", "space.visibility"]);
    // The member row is what keeps the manager in after narrowing it.
    expect(await db().select().from(spaceMembers).where(eq(spaceMembers.spaceId, id))).toHaveLength(1);
  });

  it("renames a space for its managers, keeps its address, refuses an empty or over-long name, and audits the change once", async () => {
    const org = await seedOrg();
    const manager = await seedPerson(org);
    const editor = await seedPerson(org);
    const { id, slug } = await createSpace(db(), manager, { name: "Ops", kind: "team", visibility: "org" });
    await setMemberRight(db(), manager, id, editor.id, "edit");
    await expect(renameSpace(db(), editor, id, "Operations")).rejects.toThrow(/managing this space/);
    await expect(renameSpace(db(), manager, id, "   ")).rejects.toThrow("Give the space a name.");
    await expect(renameSpace(db(), manager, id, "x".repeat(MAX_SPACE_NAME + 1))).rejects.toThrow(/at most/);
    expect(await renameSpace(db(), manager, id, "  Operations   team ")).toEqual({ name: "Operations team" });
    await renameSpace(db(), manager, id, "Operations team");
    const [row] = await db().select().from(spaces).where(eq(spaces.id, id));
    expect(row).toMatchObject({ name: "Operations team", slug });
    const renames = (await db().select().from(audit).where(eq(audit.subjectId, id))).filter((a) => a.action === "space.renamed");
    expect(renames.map((a) => a.detail)).toEqual([{ from: "Ops", to: "Operations team" }]);

    const personal = await seedSpace(org, { members: [[manager.id, "manage"]] });
    await db().update(spaces).set({ kind: "personal", typeId: null, ownerId: manager.id }).where(eq(spaces.id, personal.id));
    await expect(renameSpace(db(), manager, personal.id, "Mine")).rejects.toThrow(/personal space/);
  });
});
