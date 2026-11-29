import { eq, sql } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { MEMBERSHIP_COPY } from "@codefox/shared/access";
import { verifyUserPassword } from "@codefox/shared/auth/password.ts";
import { createSession, getSessionUser } from "@/lib/auth/session";
import { getDb } from "@/lib/db/client";
import { audit, passwordLinks, users } from "@/lib/db/schema";
import { seedOrg, seedPerson } from "@/lib/test/shell-factories";
import { addPerson, changeOwnPassword, createPasswordLink, listPeople, MembershipRefusal, passwordLinkPerson, reactivateFromAdmin, setActive, setRole, setRoleFromAdmin, usePasswordLink } from "./people";

const db = () => getDb();
const userRow = async (id: string) => (await db().select().from(users).where(eq(users.id, id)))[0]!;

describe("sessions", () => {
  it("resolve an active person, and nobody once they are switched off", async () => {
    const org = await seedOrg();
    const admin = await seedPerson(org, { role: "admin" });
    const person = await seedPerson(org);
    const { token } = await createSession(db(), person.id, {});
    expect((await getSessionUser(db(), token))!.id).toBe(person.id);
    await setActive(db(), admin, person.id, false);
    expect(await getSessionUser(db(), token)).toBeNull();
    await setActive(db(), admin, person.id, true);
    expect(await getSessionUser(db(), token)).toBeNull(); // switching off signed them out for good
    expect(await getSessionUser(db(), "ses_not-a-real-token")).toBeNull();
  });

  it("never resolve an agent", async () => {
    const org = await seedOrg();
    const agent = await seedPerson(org, { kind: "agent" });
    const { token } = await createSession(db(), agent.id, {});
    expect(await getSessionUser(db(), token)).toBeNull();
  });
});

describe("the organisation's people", () => {
  it("keeps one active manager, whatever is asked", async () => {
    const org = await seedOrg();
    const admin = await seedPerson(org, { role: "admin" });
    const member = await seedPerson(org);
    await expect(setRole(db(), admin, admin.id, "member")).rejects.toThrow(MEMBERSHIP_COPY.lastAdmin);
    await expect(setActive(db(), admin, admin.id, false)).rejects.toThrow(MEMBERSHIP_COPY.lastAdmin);
    await expect(setRole(db(), member, member.id, "admin")).rejects.toThrow(/Only a manager/);
    await setRole(db(), admin, member.id, "admin");
    // A manager who has never signed in is not one who could take over: the only
    // manager who has stays one until the other signs in.
    await expect(setRole(db(), admin, admin.id, "member")).rejects.toThrow(MEMBERSHIP_COPY.lastAdmin);
    await createSession(db(), member.id, {});
    await setRole(db(), admin, admin.id, "member");
    expect((await listPeople(db(), member)).map((p) => [p.id, p.role]).sort()).toEqual([[admin.id, "member"], [member.id, "admin"]].sort());
  });

  it("takes Foxden Admin's role and its switch back on under the same rule, audited with no Library actor", async () => {
    const org = await seedOrg();
    const admin = await seedPerson(org, { role: "admin" });
    const member = await seedPerson(org);
    await expect(setRoleFromAdmin(db(), admin.id, "member")).rejects.toBeInstanceOf(MembershipRefusal);
    await setRoleFromAdmin(db(), member.id, "admin");
    await setRoleFromAdmin(db(), admin.id, "member");
    expect((await userRow(member.id)).role).toBe("admin");
    expect((await userRow(admin.id)).role).toBe("member");
    await setActive(db(), { ...member, role: "admin" }, admin.id, false);
    await reactivateFromAdmin(db(), admin.id);
    expect((await userRow(admin.id)).deactivatedAt).toBeNull();
    const trail = await db().select().from(audit).where(eq(audit.subjectId, admin.id));
    expect(trail.filter((a) => a.actorId === null).map((a) => [a.action, a.detail])).toEqual(
      expect.arrayContaining([
        ["user.role", { to: "member", via: "codefox-admin" }],
        ["user.reactivated", { via: "codefox-admin" }],
      ]),
    );
  });

  it("refuses the agent-promotion attack: an agent is never made a manager, by a Library manager or by Foxden Admin", async () => {
    const org = await seedOrg();
    const admin = await seedPerson(org, { role: "admin" });
    const agent = await seedPerson(org, { kind: "agent" });
    await expect(setRole(db(), admin, agent.id, "admin")).rejects.toThrow(/An agent is always a member/);
    await expect(setRoleFromAdmin(db(), agent.id, "admin")).rejects.toBeInstanceOf(MembershipRefusal);
    expect((await userRow(agent.id)).role).toBe("member");
    expect(await db().select().from(audit).where(eq(audit.subjectId, agent.id))).toEqual([]);
    // And an agent never stands in for the last admin.
    await expect(setRole(db(), admin, admin.id, "member")).rejects.toThrow(MEMBERSHIP_COPY.lastAdmin);
  });

  it("refuses a person in another organisation as if they did not exist", async () => {
    const admin = await seedPerson(await seedOrg(), { role: "admin" });
    const stranger = await seedPerson(await seedOrg());
    await expect(setRole(db(), admin, stranger.id, "admin")).rejects.toThrow(/Nobody in your organisation/);
    await expect(createPasswordLink(db(), admin, stranger.id)).rejects.toThrow(/Nobody active in your organisation/);
    expect((await listPeople(db(), admin)).map((p) => p.id)).toEqual([admin.id]);
  });

  it("adds a person with a one-time link to set their password", async () => {
    const org = await seedOrg();
    const admin = await seedPerson(org, { role: "admin" });
    const { userId, token } = await addPerson(db(), admin, { email: `New.Person@${org.domain}`, name: "New Person", role: "member" });
    await expect(addPerson(db(), admin, { email: `new.person@${org.domain}`, name: "Again", role: "member" })).rejects.toThrow(/already/);
    expect(await passwordLinkPerson(db(), token)).toMatchObject({ id: userId, email: `new.person@${org.domain}` });

    const { token: stale } = await createSession(db(), userId, {});
    const user = await usePasswordLink(db(), token, "a long enough password");
    expect(user!.id).toBe(userId);
    expect(await verifyUserPassword((await userRow(userId)).passwordHash, "a long enough password")).toBe(true);
    expect(await getSessionUser(db(), stale)).toBeNull();
    // Once only.
    expect(await usePasswordLink(db(), token, "another long password")).toBeNull();
    expect(await passwordLinkPerson(db(), token)).toBeNull();
  });

  it("retires a person's older link when a new one is made, and refuses an expired one", async () => {
    const org = await seedOrg();
    const admin = await seedPerson(org, { role: "admin" });
    const person = await seedPerson(org);
    const first = await createPasswordLink(db(), admin, person.id);
    const second = await createPasswordLink(db(), admin, person.id);
    expect(await passwordLinkPerson(db(), first)).toBeNull();
    await db().update(passwordLinks).set({ expiresAt: sql`now() - interval '1 minute'` }).where(eq(passwordLinks.userId, person.id));
    expect(await usePasswordLink(db(), second, "a long enough password")).toBeNull();
  });

  it("changes your own password only with the current one", async () => {
    const org = await seedOrg();
    const admin = await seedPerson(org, { role: "admin" });
    const person = await seedPerson(org);
    await usePasswordLink(db(), await createPasswordLink(db(), admin, person.id), "the first password");
    const me = await userRow(person.id);
    await expect(changeOwnPassword(db(), me, "wrong", "the second password")).rejects.toThrow(/current password/);
    await expect(changeOwnPassword(db(), me, "the first password", "short")).rejects.toThrow();
    await changeOwnPassword(db(), me, "the first password", "the second password");
    expect(await verifyUserPassword((await userRow(person.id)).passwordHash, "the second password")).toBe(true);
  });
});
