import { sql } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { AssertionClaims } from "@codefox/shared/assertions/types.ts";
import { createDatabase, type Database } from "@/lib/db/client";
import type { StaffUser } from "@/lib/auth/types";
import { prepareTestDatabase, resetTestDatabase, TEST_DATABASE_URL } from "./helpers/database";

/**
 * Both staff-governance modes against real rows: `STAFF_MANAGED_BY=culpeo` (the default) and
 * `admin`, where Codefox Admin's sign-in assertion is authoritative over the role.
 *
 * This is the half that needs a database, and the reason it is its own file: `lib/config.ts`
 * caches its parse, so each mode needs its own module instance (`vi.resetModules()` and a fresh
 * import of `lib/auth/service`) — which `tests/staff.int.test.ts` deliberately does not do,
 * importing the service once at the top for every case.
 *
 * What it has to show, beyond "the switch is read":
 *  - the role carries across on sign-in under `admin`, onto a new account AND onto an existing
 *    one Admin has since changed — the bug that put Codefox's own product owner in front of an
 *    empty inbox with 27 conversations in it;
 *  - every local People door refuses under `admin`, with a sentence that names where to go: the
 *    role, and adding a person (a connected product has no People controls);
 *  - Enable and Disable refuse only once Admin's own switch reaches this instance (the feed
 *    paired and enforcing), and stay until then so a leaver can always be removed from somewhere;
 *  - the lockout case: Admin demoting the only administrator is kept, not applied;
 *  - `culpeo` behaves exactly as it did before the switch existed.
 */

const ADMIN_URL = "https://admin.example.test";
const PASSWORD = "a-long-test-password";

const original = process.env;

/**
 * A fresh service bound to one mode. The config parse is cached per module instance.
 *
 * `admin` is `STAFF_MANAGED_BY=admin` alone, which is all the handover asks for: the access feed is unpaired, so
 * taking a grant away in Admin ends nothing here. `admin-enforced` adds the feed and `ACCESS_ENFORCEMENT=enforce`,
 * the box where Admin's switch is real. Nothing here polls: the fold is handed its grants.
 */
async function serviceFor(mode: "culpeo" | "admin" | "admin-enforced") {
  const { STAFF_MANAGED_BY, SEED_OWNER_EMAIL, CODEFOX_AUTH_ISSUER, CODEFOX_AUTH_ORIGIN, CODEFOX_AUTH_FEED_SECRET, CODEFOX_APEX, ACCESS_ENFORCEMENT, ...inherited } = original;
  process.env = {
    ...inherited,
    APP_SECRET: "a-communications-test-secret-long-enough",
    DATABASE_URL: TEST_DATABASE_URL,
    BASE_URL: "https://communications.example.test",
    ORG_NAME: "Test team",
    ...(mode === "culpeo" ? {} : { STAFF_MANAGED_BY: "admin", CODEFOX_AUTH_ISSUER: ADMIN_URL }),
    ...(mode === "admin-enforced"
      ? { CODEFOX_AUTH_ORIGIN: ADMIN_URL, CODEFOX_AUTH_FEED_SECRET: "a-feed-secret-of-at-least-thirty-two-characters", ACCESS_ENFORCEMENT: "enforce" }
      : {}),
  };
  vi.resetModules();
  return import("@/lib/auth/service");
}

/** Admin's assertion for one person, carrying the role it grants them for this app. */
function claims(email: string, appRole: string, appUserId: string | null = null): AssertionClaims {
  return {
    iss: ADMIN_URL, aud: "communications", sub: `idn_${email}`, exp: 0, iat: 0, jti: `jti_${email}`,
    email, name: "Signed In", orgId: "org_codefox", app_user_id: appUserId,
    app_role: appRole, grants: [{ app: "communications", role: appRole }],
  };
}

describe("who manages staff roles, against real rows", () => {
  let db: Database;
  let close: () => Promise<void>;

  beforeAll(async () => {
    process.env.APP_SECRET = "a-communications-test-secret-long-enough";
    process.env.DATABASE_URL = TEST_DATABASE_URL;
    process.env.BASE_URL = "https://communications.example.test";
    process.env.ORG_NAME = "Test team";
    await prepareTestDatabase();
    ({ db, close } = createDatabase(TEST_DATABASE_URL));
  });
  beforeEach(async () => resetTestDatabase());
  afterAll(async () => {
    process.env = original;
    await close?.();
  });

  const roleOf = async (id: string) =>
    String((await db.execute(sql`select role from users where id = ${id}`))[0]!.role);
  const statusOf = async (id: string) =>
    String((await db.execute(sql`select status from users where id = ${id}`))[0]!.status);

  /**
   * An account the way one comes to exist while Admin manages the people: by a first sign-in with Codefox,
   * in the role Admin granted. Never `provisionUser`, which refuses in that mode.
   */
  const signedIn = async (service: Awaited<ReturnType<typeof serviceFor>>, email: string, role = "member") =>
    (await service.provisionCodefoxUser(db, claims(email, role))) as StaffUser;

  describe("Codefox Admin governs (STAFF_MANAGED_BY=admin)", () => {
    it("writes the granted role onto a brand-new account instead of flattening it to member", async () => {
      const service = await serviceFor("admin");
      const user = await service.provisionCodefoxUser(db, claims("owner@example.test", "admin")) as StaffUser | null;
      // Before this switch existed `provisionCodefoxUser` inserted `role: "member"` flat, so an
      // Admin administrator arrived here as a member and saw no inbox at all.
      expect(user).toMatchObject({ email: "owner@example.test", role: "admin", status: "active" });
      expect(await roleOf(user!.id)).toBe("admin");
    });

    it("folds a role Admin has since changed onto an account that already existed", async () => {
      const service = await serviceFor("admin");
      const keeper = await service.provisionUser(db, { email: "keeper@example.test", name: "Keeper", password: PASSWORD, role: "admin" });
      const member = await signedIn(service, "person@example.test");

      const promoted = await service.provisionCodefoxUser(db, claims("person@example.test", "admin", member.id));
      expect(promoted).toMatchObject({ id: member.id, role: "admin" });
      expect(await roleOf(member.id)).toBe("admin");

      // And back down again, now that `keeper` is not the only administrator.
      const demoted = await service.provisionCodefoxUser(db, claims("person@example.test", "member", member.id));
      expect(demoted).toMatchObject({ id: member.id, role: "member" });
      expect(await roleOf(member.id)).toBe("member");
      expect(await roleOf(keeper.id)).toBe("admin");

      // Admin's own change, with no person in this instance behind it.
      const events = await db.execute(sql`
        select actor_user_id, details from audit_events where action = 'staff_role_changed' order by created_at
      `);
      expect(events).toHaveLength(2);
      expect(events.every((row) => row.actor_user_id === null)).toBe(true);
      expect(events.map((row) => (row.details as { toRole: string; source: string }))).toEqual([
        { targetId: member.id, fromRole: "member", toRole: "admin", source: "codefox-admin" },
        { targetId: member.id, fromRole: "admin", toRole: "member", source: "codefox-admin" },
      ]);
    });

    it("changes nobody on a role word this product does not know", async () => {
      const service = await serviceFor("admin");
      const member = await signedIn(service, "person@example.test");
      // Admin's vocabulary is wider than Culpeo's — Fennec's `manager`, for one. An unknown word
      // leaves the row as it is rather than guessing, and a new account still lands as a member.
      expect(await service.provisionCodefoxUser(db, claims("person@example.test", "manager", member.id))).toMatchObject({ role: "member" });
      expect(await roleOf(member.id)).toBe("member");
      const fresh = await service.provisionCodefoxUser(db, claims("new@example.test", "manager"));
      expect(fresh).toMatchObject({ role: "member" });
    });

    it("keeps the only administrator an administrator when Admin's answer would empty the instance", async () => {
      const service = await serviceFor("admin");
      const only = await service.provisionUser(db, { email: "only@example.test", name: "Only", password: PASSWORD, role: "admin" });
      const warn = vi.spyOn(console, "warn").mockImplementation(() => {});

      // Applying this leaves an install where nobody can add staff, grant an inbox or configure
      // anything, and no door anywhere can put it right. So it is kept, and sign-in still works —
      // a stale role is recoverable, a locked front door with no administrator is not.
      const signedIn = await service.provisionCodefoxUser(db, claims("only@example.test", "member", only.id));
      expect(signedIn).toMatchObject({ id: only.id, role: "admin" });
      expect(await roleOf(only.id)).toBe("admin");
      expect(warn.mock.calls.flat().join(" ")).toMatch(/kept .*'s role: Codefox Admin's member was refused \(last-admin\)/);
      // Refused, so nothing was written — not an audit row claiming a change that did not happen.
      expect(await db.execute(sql`select 1 from audit_events where action = 'staff_role_changed'`)).toHaveLength(0);
      warn.mockRestore();
    });

    it("applies the same demotion once Admin has promoted somebody else first", async () => {
      // The recovery path the refusal above leaves open: Admin gets what it asked for, in two
      // sign-ins rather than one, without ever passing through zero administrators.
      const service = await serviceFor("admin");
      const only = await service.provisionUser(db, { email: "only@example.test", name: "Only", password: PASSWORD, role: "admin" });
      await service.provisionCodefoxUser(db, claims("second@example.test", "admin"));
      expect(await service.provisionCodefoxUser(db, claims("only@example.test", "member", only.id))).toMatchObject({ role: "member" });
      expect(await roleOf(only.id)).toBe("member");
    });

    it("folds the access feed's live grants onto active accounts, role only, and the last administrator stays", async () => {
      // The worker's periodic fold (`syncStaffRolesFromAdmin`): a role changed in Admin reaches a person who
      // never signs in with Codefox again. Nobody without a live grant moves, a switched-off account is not
      // touched (enabling and disabling are still Culpeo's on this box, whose feed does not enforce), and the
      // last-administrator lock still holds.
      const service = await serviceFor("admin");
      const only = await service.provisionUser(db, { email: "only@example.test", name: "Only", password: PASSWORD, role: "admin" });
      const member = await signedIn(service, "member@example.test");
      const ungranted = await signedIn(service, "ungranted@example.test");
      const off = await signedIn(service, "off@example.test");
      await db.execute(sql`update users set status = 'deactivated' where id = ${off.id}`);
      const at = new Date().toISOString();
      const grants = new Map([
        [only.id, { role: "member", grantedAt: at }],
        [member.id, { role: "admin", grantedAt: at }],
        [off.id, { role: "admin", grantedAt: at }],
      ]);

      // Promotions first, so moving the badge from `only` to `member` is not refused as the last admin.
      expect(await service.syncStaffRolesFromAdmin(db, async () => grants)).toEqual({ changed: 2, refused: 0, reactivated: 0 });
      expect(await roleOf(member.id)).toBe("admin");
      expect(await roleOf(only.id)).toBe("member");
      expect(await roleOf(ungranted.id)).toBe("member");
      expect(await roleOf(off.id)).toBe("member");
      const offRow = (await db.execute(sql`select status from users where id = ${off.id}`))[0]!;
      expect(offRow.status).toBe("deactivated");

      // Admin now demoting the only administrator left is kept, not applied.
      const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
      grants.set(member.id, { role: "member", grantedAt: at });
      expect(await service.syncStaffRolesFromAdmin(db, async () => grants)).toEqual({ changed: 0, refused: 1, reactivated: 0 });
      expect(await roleOf(member.id)).toBe("admin");
      warn.mockRestore();
    });

    it("refuses every local role door, naming Codefox Admin and what Culpeo still does", async () => {
      const service = await serviceFor("admin");
      const admin = await service.provisionUser(db, { email: "admin@example.test", name: "Admin", password: PASSWORD, role: "admin" });
      const member = await signedIn(service, "member@example.test");

      // `setUserRole` is the one service behind all three role doors — `PATCH /api/staff/:id/role`,
      // `set_staff_role` over MCP and the `<select>` — so one refusal is all three refusing.
      await expect(service.setUserRole(db, admin, member.id, "admin")).rejects.toMatchObject({
        code: "auth.role_managed_by_admin",
        status: 409,
        message: `Staff roles are managed in Foxden Admin, at ${ADMIN_URL}. Set the role there and it applies at that person's next sign-in. Culpeo still grants inboxes.`,
      });
      expect(await roleOf(member.id)).toBe("member");
    });

    it("adds nobody here, member or administrator, and says where a person is added", async () => {
      // A connected product has no People controls of its own. `provisionUser` is the one service behind
      // `POST /api/staff`, the form that called it and `npm run provision-user`, so one refusal is all three.
      // A password account made here would be one Admin never granted and no assertion could ever reach.
      const service = await serviceFor("admin");
      await service.provisionUser(db, { email: "admin@example.test", name: "Admin", password: PASSWORD, role: "admin" });
      for (const role of ["member", "admin"] as const) {
        await expect(service.provisionUser(db, { email: "new@example.test", name: "New", password: PASSWORD, role })).rejects.toMatchObject({
          code: "auth.people_managed_by_admin",
          status: 409,
          message: `People are added in Foxden Admin, at ${ADMIN_URL}. Give the person access to Culpeo there and their account appears here at their first sign-in.`,
        });
      }
      expect(await db.execute(sql`select 1 from users where email = 'new@example.test'`)).toHaveLength(0);
      // The door that is left: Admin grants access, and the account is made at that person's first sign-in.
      expect(await signedIn(service, "new@example.test")).toMatchObject({ email: "new@example.test", role: "member", status: "active" });
    });

    it("refuses `npm run staff-role` too, with the same sentence the screen gives", async () => {
      // A script that quietly overrode central governance would make the setting a lie, and shell
      // access is not an argument for silence — the operator who has it can unset the switch.
      const service = await serviceFor("admin");
      await service.provisionUser(db, { email: "admin@example.test", name: "Admin", password: PASSWORD, role: "admin" });
      const member = await signedIn(service, "member@example.test");
      await expect(service.setUserRoleByEmail(db, { email: "member@example.test", role: "admin" }))
        .rejects.toMatchObject({
          code: "auth.role_managed_by_admin",
          message: expect.stringContaining(ADMIN_URL),
        });
      expect(await roleOf(member.id)).toBe("member");
    });

    it("still lets the CLI create the first administrator on a fresh install", async () => {
      // `scripts/provision-user.ts` is the documented and only way to get a first administrator.
      // Refusing it with no active administrator in the table would hand the operator an instance
      // nobody can administer — the same invariant, from the other end.
      const service = await serviceFor("admin");
      const first = await service.provisionUser(db, { email: "first@example.test", name: "First", password: PASSWORD, role: "admin" });
      expect(first.role).toBe("admin");
      // Once one exists, the door closes again.
      await expect(service.provisionUser(db, { email: "second@example.test", name: "Second", password: PASSWORD, role: "admin" }))
        .rejects.toMatchObject({ code: "auth.people_managed_by_admin" });
    });

    it("makes that exception for the first administrator only, never for a member", async () => {
      // An empty instance needs somebody who can administer it, not a member account Admin never granted.
      const service = await serviceFor("admin");
      await expect(service.provisionUser(db, { email: "early@example.test", name: "Early", password: PASSWORD, role: "member" }))
        .rejects.toMatchObject({ code: "auth.people_managed_by_admin" });
    });

    it("still answers an unchanged re-run of provision-user idempotently", async () => {
      // `provision-user` is documented idempotent when every detail matches, and the bootstrap
      // command an operator re-runs is exactly the `role: admin` one this mode refuses. The guard
      // therefore sits past that answer: it refuses a creation, never a re-run that changes nothing.
      const service = await serviceFor("admin");
      const first = await service.provisionUser(db, { email: "first@example.test", name: "First", password: PASSWORD, role: "admin" });
      expect(await service.provisionUser(db, { email: "first@example.test", name: "First", password: PASSWORD, role: "admin" }))
        .toMatchObject({ id: first.id, role: "admin" });
      // A re-run that would *change* the role is still the role door, and still refused as one.
      await expect(service.provisionUser(db, { email: "first@example.test", name: "First", password: PASSWORD, role: "member" }))
        .rejects.toMatchObject({ code: "auth.user_exists" });
    });

    it("leaves disabling an account here while Admin's own switch does not reach this instance", async () => {
      // `STAFF_MANAGED_BY=admin` alone: the feed is unpaired, so taking this person's access away in Admin
      // would end nothing here. If Disable refused on this box the mode could strand an instance with a
      // leaver nobody can remove, which is the failure the whole design is arranged to avoid.
      const service = await serviceFor("admin");
      const admin = await service.provisionUser(db, { email: "admin@example.test", name: "Admin", password: PASSWORD, role: "admin" });
      const member = await signedIn(service, "member@example.test");
      const grant = { userId: member.id, inboxId: "00000000-0000-4000-8000-000000000001", action: "grant" as const };
      expect(await service.setInboxAccess(db, admin, grant)).toBe("granted");
      expect((await service.setUserStatus(db, admin, member.id, false)).status).toBe("deactivated");
      expect((await service.setUserStatus(db, admin, member.id, true)).status).toBe("active");
    });
  });

  describe("Codefox Admin is also the switch (the feed paired and enforcing)", () => {
    const INBOX = "00000000-0000-4000-8000-000000000001";

    it("refuses to switch an account off or on here, and still grants an inbox", async () => {
      // Taking the person's access away in Admin now ends their sessions and gateway calls here, so a
      // second switch would be a second home for the same setting. `setUserStatus` is the one service
      // behind `PATCH /api/staff/:id` and `set_staff_status`, so one refusal is both.
      const service = await serviceFor("admin-enforced");
      const admin = await service.provisionUser(db, { email: "admin@example.test", name: "Admin", password: PASSWORD, role: "admin" });
      const member = await signedIn(service, "member@example.test");
      for (const active of [false, true]) {
        await expect(service.setUserStatus(db, admin, member.id, active)).rejects.toMatchObject({
          code: "auth.people_managed_by_admin",
          status: 409,
          message: expect.stringContaining(`People are switched off and on in Foxden Admin, at ${ADMIN_URL}.`),
        });
      }
      expect(await statusOf(member.id)).toBe("active");
      expect(await db.execute(sql`select 1 from audit_events where action in ('staff_disabled', 'staff_enabled')`)).toHaveLength(0);
      // Which inboxes a person sees is the one People choice that stays Culpeo's in every mode.
      expect(await service.setInboxAccess(db, admin, { userId: member.id, inboxId: INBOX, action: "grant" })).toBe("granted");
    });

    it("switches an account back on for a grant Admin gave after it was switched off, and for no older one", async () => {
      // With no Enable here, the way back is Admin's: the suite's rule (`grantsToReactivate`). An older
      // grant is the one this instance already overruled, so it changes nothing, however often it is folded.
      const service = await serviceFor("admin-enforced");
      await service.provisionUser(db, { email: "admin@example.test", name: "Admin", password: PASSWORD, role: "admin" });
      const back = await signedIn(service, "back@example.test");
      const stays = await signedIn(service, "stays@example.test");
      const ungranted = await signedIn(service, "ungranted@example.test");
      const offAt = new Date("2026-11-01T12:00:00Z");
      for (const id of [back.id, stays.id, ungranted.id]) {
        await db.execute(sql`update users set status = 'deactivated', updated_at = ${offAt.toISOString()}::timestamptz where id = ${id}`);
      }
      const grants = new Map([
        [back.id, { role: "member", grantedAt: "2026-11-02T09:00:00Z" }],
        [stays.id, { role: "member", grantedAt: "2026-10-20T09:00:00Z" }],
      ]);

      expect(await service.syncStaffRolesFromAdmin(db, async () => grants)).toEqual({ changed: 0, refused: 0, reactivated: 1 });
      expect(await statusOf(back.id)).toBe("active");
      expect(await statusOf(stays.id)).toBe("deactivated");
      expect(await statusOf(ungranted.id)).toBe("deactivated");
      // Admin's own change, with no person in this instance behind it.
      const events = await db.execute(sql`select actor_user_id, details from audit_events where action = 'staff_enabled'`);
      expect(events).toHaveLength(1);
      expect(events[0]!.actor_user_id).toBeNull();
      expect(events[0]!.details).toEqual({ targetId: back.id, source: "codefox-admin" });
      // And once is once: the next fold finds nobody to switch on.
      expect(await service.syncStaffRolesFromAdmin(db, async () => grants)).toEqual({ changed: 0, refused: 0, reactivated: 0 });
    });

    it("never switches an agent back on", async () => {
      const service = await serviceFor("admin-enforced");
      await service.provisionUser(db, { email: "admin@example.test", name: "Admin", password: PASSWORD, role: "admin" });
      const agent = await signedIn(service, "agent@example.test");
      await db.execute(sql`update users set kind = 'agent', status = 'deactivated', updated_at = '2026-11-01T12:00:00Z'::timestamptz where id = ${agent.id}`);
      const grants = new Map([[agent.id, { role: "member", grantedAt: "2026-11-02T09:00:00Z" }]]);
      expect(await service.syncStaffRolesFromAdmin(db, async () => grants)).toEqual({ changed: 0, refused: 0, reactivated: 0 });
      expect(await statusOf(agent.id)).toBe("deactivated");
    });
  });

  describe("Culpeo manages its own (the default)", () => {
    it("folds nothing from the access feed", async () => {
      const service = await serviceFor("culpeo");
      const member = await service.provisionUser(db, { email: "member@example.test", name: "Member", password: PASSWORD, role: "member" });
      const grants = new Map([[member.id, { role: "admin", grantedAt: new Date().toISOString() }]]);
      expect(await service.syncStaffRolesFromAdmin(db, async () => grants)).toEqual({ changed: 0, refused: 0, reactivated: 0 });
      expect(await roleOf(member.id)).toBe("member");
    });

    it("promotes and demotes locally, and audits it against the acting administrator", async () => {
      const service = await serviceFor("culpeo");
      const admin = await service.provisionUser(db, { email: "admin@example.test", name: "Admin", password: PASSWORD, role: "admin" });
      const member = await service.provisionUser(db, { email: "member@example.test", name: "Member", password: PASSWORD, role: "member" });

      expect(await service.setUserRole(db, admin, member.id, "admin")).toMatchObject({ id: member.id, role: "admin", inboxIds: [] });
      expect(await roleOf(member.id)).toBe("admin");
      const [event] = await db.execute(sql`select actor_user_id, details from audit_events where action = 'staff_role_changed'`);
      // A person did this, so the trail names them — and carries no `source`, which is Admin's mark.
      expect(event!.actor_user_id).toBe(admin.id);
      expect(event!.details).toEqual({ targetId: member.id, fromRole: "member", toRole: "admin" });
    });

    it("still refuses to demote the last administrator", async () => {
      const service = await serviceFor("culpeo");
      const only = await service.provisionUser(db, { email: "only@example.test", name: "Only", password: PASSWORD, role: "admin" });
      await expect(service.setUserRole(db, only, only.id, "member")).rejects.toMatchObject({ code: "auth.last_admin", status: 409 });
      expect(await roleOf(only.id)).toBe("admin");
    });

    it("ignores the role in an assertion entirely — a central sign-in lands as a member", async () => {
      // The default cannot quietly start honouring Admin's role: an install that upgrades into
      // this build behaves exactly as it did yesterday.
      const service = await serviceFor("culpeo");
      const user = await service.provisionCodefoxUser(db, claims("owner@example.test", "admin")) as StaffUser | null;
      expect(user).toMatchObject({ email: "owner@example.test", role: "member" });
      expect(await roleOf(user!.id)).toBe("member");
    });

    describe("the first owner (`SEED_OWNER_EMAIL`)", () => {
      // Without it an install reached only through Admin had no manager at all, the Owner included: every sign-in
      // with Codefox landed as a member with no inbox, and only `npm run staff-role` on the box could change that.
      const ownerService = async () => {
        const service = await serviceFor("culpeo");
        process.env.SEED_OWNER_EMAIL = " Owner@Example.Test ";
        return service;
      };

      it("makes the owner's first sign-in a manager, audited as the first owner", async () => {
        const service = await ownerService();
        const user = await service.provisionCodefoxUser(db, claims("owner@example.test", "member")) as StaffUser;
        expect(user).toMatchObject({ email: "owner@example.test", role: "admin" });
        expect(await roleOf(user.id)).toBe("admin");
        const [event] = await db.execute(sql`select actor_user_id, details from audit_events where action = 'staff_role_changed'`);
        expect(event!.actor_user_id).toBeNull();
        expect(event!.details).toEqual({ targetId: user.id, fromRole: "member", toRole: "admin", source: "first-owner" });
      });

      it("repairs an install where the owner and others already arrived as members", async () => {
        const service = await ownerService();
        const colleague = await signedIn(service, "colleague@example.test");
        delete process.env.SEED_OWNER_EMAIL;
        const owner = await signedIn(service, "owner@example.test");
        expect(owner.role).toBe("member");
        process.env.SEED_OWNER_EMAIL = "owner@example.test";
        expect(await service.provisionCodefoxUser(db, claims("owner@example.test", "member", owner.id))).toMatchObject({ role: "admin" });
        expect(await roleOf(colleague.id)).toBe("member");
      });

      it("changes nothing once a manager exists, and nobody else is made one", async () => {
        const service = await ownerService();
        expect(await signedIn(service, "first@example.test")).toMatchObject({ role: "member" });
        await service.provisionUser(db, { email: "admin@example.test", name: "Admin", password: PASSWORD, role: "admin" });
        expect(await signedIn(service, "owner@example.test")).toMatchObject({ role: "member" });
        expect(await db.execute(sql`select 1 from audit_events where action = 'staff_role_changed'`)).toHaveLength(0);
      });
    });

    it("leaves an existing account's role alone when Admin's answer differs", async () => {
      const service = await serviceFor("culpeo");
      const admin = await service.provisionUser(db, { email: "admin@example.test", name: "Admin", password: PASSWORD, role: "admin" });
      expect(await service.provisionCodefoxUser(db, claims("admin@example.test", "member", admin.id))).toMatchObject({ role: "admin" });
      expect(await roleOf(admin.id)).toBe("admin");
      expect(await db.execute(sql`select 1 from audit_events where action = 'staff_role_changed'`)).toHaveLength(0);
    });

    describe("`npm run staff-role`, the escape hatch from the box", () => {
      it("promotes by email with no signed-in actor, recording that the CLI did it", async () => {
        // The night this exists for: the product owner is a member, the only administrator is a
        // colleague, and the alternative was a hand-written UPDATE against production.
        const service = await serviceFor("culpeo");
        await service.provisionUser(db, { email: "colleague@example.test", name: "Colleague", password: PASSWORD, role: "admin" });
        const owner = await service.provisionUser(db, { email: "Owner@Example.Test ", name: "Owner", password: PASSWORD, role: "member" });

        // The address is normalised the way every other door normalises it.
        const updated = await service.setUserRoleByEmail(db, { email: " OWNER@example.test ", role: "admin" });
        expect(updated).toMatchObject({ id: owner.id, role: "admin" });
        expect(await roleOf(owner.id)).toBe("admin");

        const [event] = await db.execute(sql`select actor_user_id, details from audit_events where action = 'staff_role_changed'`);
        // No actor, because there was no person — and `source` so the trail says which of the two
        // actor-less paths this was, rather than leaving a reader to guess between CLI and Admin.
        expect(event!.actor_user_id).toBeNull();
        expect(event!.details).toEqual({ targetId: owner.id, fromRole: "member", toRole: "admin", source: "cli" });
      });

      it("holds the last-administrator invariant through this path as well", async () => {
        // The reason it calls the service rather than writing `users.role`: a shell is the authority
        // for *who* may do this, never a reason to let the instance be left unadministrable.
        const service = await serviceFor("culpeo");
        const only = await service.provisionUser(db, { email: "only@example.test", name: "Only", password: PASSWORD, role: "admin" });
        await expect(service.setUserRoleByEmail(db, { email: "only@example.test", role: "member" }))
          .rejects.toThrow("The last person who can manage Culpeo cannot be moved to Can use. Give someone else Can manage first.");
        expect(await roleOf(only.id)).toBe("admin");
      });
    });

    it("lets an administrator be created locally, which is what it has always done", async () => {
      const service = await serviceFor("culpeo");
      await service.provisionUser(db, { email: "first@example.test", name: "First", password: PASSWORD, role: "admin" });
      expect((await service.provisionUser(db, { email: "second@example.test", name: "Second", password: PASSWORD, role: "admin" })).role).toBe("admin");
    });
  });
});
