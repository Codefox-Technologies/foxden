import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Role } from "@codefox/shared/access";
import { newId } from "@/common/ids";

/**
 * Portal access from the staff side (PRD P-1, and Bastian's "owners only").
 *
 * Three things worth a database rather than a unit test: that only an owner can
 * mint an external credential, that revoking one takes effect on the partner's
 * next request rather than whenever their cookie lapses, and that restoring
 * access does not quietly hand back a password.
 */
describe("portal account administration", () => {
  let db: typeof import("@/db/client").db;
  let sql: typeof import("@/db/client").sql;
  let schema: typeof import("@/db/schema");
  let accounts: typeof import("@/modules/partners/portal-accounts");
  let invite: typeof import("@/modules/portal/invite");
  let auth: typeof import("@/modules/portal/auth");
  let eq: typeof import("drizzle-orm").eq;
  let inArray: typeof import("drizzle-orm").inArray;

  const ids = {
    brand: newId("br"),
    owner: newId("usr"),
    member: newId("usr"),
    contact: newId("ct"),
    partner: newId("prt"),
  };
  const email = `${ids.partner}@partner.test`;
  const password = "a-long-enough-password";

  const asOwner = { userId: ids.owner, role: "admin" as const };
  const asMember = { userId: ids.member, role: "member" as const };

  beforeAll(async () => {
    ({ db, sql } = await import("@/db/client"));
    schema = await import("@/db/schema");
    accounts = await import("@/modules/partners/portal-accounts");
    invite = await import("@/modules/portal/invite");
    auth = await import("@/modules/portal/auth");
    ({ eq, inArray } = await import("drizzle-orm"));

    await db.insert(schema.brands).values({ id: ids.brand, name: "Accounts", slug: ids.brand });
    await db.insert(schema.users).values([
      { id: ids.owner, email: `${ids.owner}@test.local`, name: "Olive Owner", role: "admin" },
      { id: ids.member, email: `${ids.member}@test.local`, name: "Mel Member", role: "member" },
    ]);
    await db.insert(schema.contacts).values({ id: ids.contact, firstName: "Pat", lastName: "Partner" });
    await db.insert(schema.partners).values({
      id: ids.partner,
      contactId: ids.contact,
      brandId: ids.brand,
      name: "Atlas Freight",
      status: "active",
      kind: "referral",
    });
  });

  afterAll(async () => {
    await db.delete(schema.partnerUsers).where(eq(schema.partnerUsers.partnerId, ids.partner));
    await db.delete(schema.partners).where(eq(schema.partners.id, ids.partner));
    await db.delete(schema.contacts).where(eq(schema.contacts.id, ids.contact));
    await db.delete(schema.users).where(inArray(schema.users.id, [ids.owner, ids.member]));
    await db.delete(schema.brands).where(eq(schema.brands.id, ids.brand));
    await sql.end({ timeout: 5 });
  });

  const issue = (actor: { userId: string; role: Role } = asOwner) =>
    invite.invitePartnerToPortal(db, {
      partnerId: ids.partner,
      email,
      name: "Pat Partner",
      actorUserId: actor.userId,
      actorRole: actor.role,
    });

  it("refuses to mint an invite for anyone but an owner", async () => {
    const refused = await issue(asMember);
    expect(refused).toEqual({ ok: false, refusal: "forbidden" });
    // And nothing was written on the way to refusing.
    expect(await accounts.listPartnerPortalAccounts(db, ids.partner)).toEqual([]);
  });

  it("reports the state of an account through its whole life", async () => {
    const issued = await issue();
    expect(issued.ok).toBe(true);
    if (!issued.ok) return;

    const invited = await accounts.listPartnerPortalAccounts(db, ids.partner);
    expect(invited).toHaveLength(1);
    expect(invited[0]!.state).toBe("invited");
    expect(invited[0]!.email).toBe(email);
    expect(invited[0]!.lastLoginAt).toBeNull();
    // The hash is read to derive the state and never emitted.
    expect(Object.keys(invited[0]!)).not.toContain("passwordHash");
    // The Partners list's one word for it.
    expect((await accounts.portalStateByPartner(db, [ids.partner])).get(ids.partner)).toBe("invited");

    await invite.consumePortalInvite(db, issued.invite.token, password);
    const active = await accounts.listPartnerPortalAccounts(db, ids.partner);
    expect(active[0]!.state).toBe("active");
    expect(active[0]!.inviteExpiresAt).toBeNull();
    expect((await accounts.portalStateByPartner(db, [ids.partner])).get(ids.partner)).toBe("active");

    await auth.loginPartner(db, email, password);
    const signedIn = await accounts.listPartnerPortalAccounts(db, ids.partner);
    expect(signedIn[0]!.lastLoginAt).not.toBeNull();
  });

  it("shows an unused invite as expired once its week is up", async () => {
    const account = (await accounts.listPartnerPortalAccounts(db, ids.partner))[0]!;
    await db
      .update(schema.partnerUsers)
      .set({ passwordHash: null, inviteExpiresAt: new Date(Date.now() - 1000) })
      .where(eq(schema.partnerUsers.id, account.id));
    expect((await accounts.listPartnerPortalAccounts(db, ids.partner))[0]!.state).toBe(
      "invite_expired",
    );
    // Put it back the way the previous test left it.
    const restored = await invite.invitePartnerToPortal(db, {
      partnerId: ids.partner,
      email,
      name: "Pat Partner",
      actorUserId: ids.owner,
      actorRole: "admin",
    });
    expect(restored.ok).toBe(true);
    if (restored.ok) await invite.consumePortalInvite(db, restored.invite.token, password);
  });

  it("revokes on the next request, not whenever the cookie lapses", async () => {
    const account = (await accounts.listPartnerPortalAccounts(db, ids.partner))[0]!;
    const login = await auth.loginPartner(db, email, password);
    expect(login.ok).toBe(true);
    if (!login.ok) return;
    // The session resolves right up until the moment access is revoked.
    expect(await auth.validatePartnerSession(db, login.token)).not.toBeNull();

    await accounts.setPortalAccountDisabled(db, { partnerUserId: account.id, disabled: true }, asOwner);

    expect(await auth.validatePartnerSession(db, login.token)).toBeNull();
    expect(await auth.loginPartner(db, email, password)).toEqual({ ok: false });
    expect((await accounts.listPartnerPortalAccounts(db, ids.partner))[0]!.state).toBe("disabled");
    expect((await accounts.portalStateByPartner(db, [ids.partner])).get(ids.partner)).toBe("disabled");
  });

  it("refuses to revoke or restore for anyone but an owner", async () => {
    const account = (await accounts.listPartnerPortalAccounts(db, ids.partner))[0]!;
    await expect(
      accounts.setPortalAccountDisabled(db, { partnerUserId: account.id, disabled: false }, asMember),
    ).rejects.toThrow("forbidden");
    expect((await accounts.listPartnerPortalAccounts(db, ids.partner))[0]!.state).toBe("disabled");
  });

  it("will not re-invite a revoked account, so restoring stays a deliberate act", async () => {
    expect(await issue()).toEqual({ ok: false, refusal: "account_disabled" });
  });

  it("restores access without restoring a password", async () => {
    const account = (await accounts.listPartnerPortalAccounts(db, ids.partner))[0]!;
    await accounts.setPortalAccountDisabled(db, { partnerUserId: account.id, disabled: false }, asOwner);
    expect((await accounts.listPartnerPortalAccounts(db, ids.partner))[0]!.state).toBe("active");
    // The password it had before revocation is the password it still has —
    // restoring is not a reset, and it is not a lockout either.
    expect((await auth.loginPartner(db, email, password)).ok).toBe(true);
  });

  it("is scoped to one partner, and answers nothing for a bogus id", async () => {
    for (const bogus of ["", "prt_nope", "' OR 1=1 --"]) {
      expect(await accounts.listPartnerPortalAccounts(db, bogus)).toEqual([]);
      // A partner with no account is absent from the list's map, not "revoked".
      expect((await accounts.portalStateByPartner(db, [bogus])).size).toBe(0);
    }
    expect((await accounts.portalStateByPartner(db, [])).size).toBe(0);
  });
});
