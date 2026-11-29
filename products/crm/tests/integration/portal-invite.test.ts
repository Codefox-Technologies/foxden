import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { newId } from "@/common/ids";

/**
 * How a portal account comes into existence, and how it can't (PRD P-1).
 *
 * The properties that matter are all failure-shaped — a token that works twice,
 * an invite that outlives its week, a reset form that answers differently for a
 * real address — so they are the ones asserted here.
 */
describe("partner portal invite integration", () => {
  let db: typeof import("@/db/client").db;
  let sql: typeof import("@/db/client").sql;
  let schema: typeof import("@/db/schema");
  let invite: typeof import("@/modules/portal/invite");
  let portal: typeof import("@/modules/portal/auth");
  let eq: typeof import("drizzle-orm").eq;
  let inArray: typeof import("drizzle-orm").inArray;

  const password = "a properly long passphrase";
  const ids = {
    brand: newId("br"),
    staff: newId("usr"),
    contactA: newId("ct"),
    partnerA: newId("prt"),
    contactB: newId("ct"),
    partnerB: newId("prt"),
    contactDelivery: newId("ct"),
    partnerDelivery: newId("prt"),
    contactPending: newId("ct"),
    partnerPending: newId("prt"),
  };
  const emailA = `${ids.partnerA}@partner.test`;

  beforeAll(async () => {
    ({ db, sql } = await import("@/db/client"));
    schema = await import("@/db/schema");
    invite = await import("@/modules/portal/invite");
    portal = await import("@/modules/portal/auth");
    ({ eq, inArray } = await import("drizzle-orm"));

    await db.insert(schema.brands).values({ id: ids.brand, name: "Invite Test", slug: ids.brand });
    await db.insert(schema.users).values({
      id: ids.staff,
      email: `${ids.staff}@test.local`,
      name: "Owner",
      role: "admin",
    });
    await db.insert(schema.contacts).values([
      { id: ids.contactA, firstName: "Partner", lastName: "A" },
      { id: ids.contactB, firstName: "Partner", lastName: "B" },
      { id: ids.contactDelivery, firstName: "Delivery", lastName: "Co" },
      { id: ids.contactPending, firstName: "Pending", lastName: "Co" },
    ]);
    await db.insert(schema.partners).values([
      { id: ids.partnerA, contactId: ids.contactA, brandId: ids.brand, name: "A", status: "active", kind: "referral" },
      { id: ids.partnerB, contactId: ids.contactB, brandId: ids.brand, name: "B", status: "active", kind: "referral" },
      { id: ids.partnerDelivery, contactId: ids.contactDelivery, brandId: ids.brand, name: "D", status: "active", kind: "delivery" },
      { id: ids.partnerPending, contactId: ids.contactPending, brandId: ids.brand, name: "P", status: "pending", kind: "referral" },
    ]);
  });

  afterAll(async () => {
    const partnerIds = [ids.partnerA, ids.partnerB, ids.partnerDelivery, ids.partnerPending];
    await db.delete(schema.partnerUsers).where(inArray(schema.partnerUsers.partnerId, partnerIds));
    await db.delete(schema.partners).where(inArray(schema.partners.id, partnerIds));
    await db
      .delete(schema.contacts)
      .where(inArray(schema.contacts.id, [ids.contactA, ids.contactB, ids.contactDelivery, ids.contactPending]));
    await db.delete(schema.users).where(eq(schema.users.id, ids.staff));
    await db.delete(schema.brands).where(eq(schema.brands.id, ids.brand));
    await sql.end({ timeout: 5 });
  });

  const issue = (email = emailA, partnerId = ids.partnerA) =>
    invite.invitePartnerToPortal(db, {
      partnerId,
      email,
      name: "Portal Person",
      actorUserId: ids.staff,
      actorRole: "admin",
    });

  it("invites, and the token lets the partner set a password and sign in", async () => {
    const issued = await issue();
    expect(issued.ok).toBe(true);
    if (!issued.ok) return;

    // No password yet — an invite is not a login.
    expect(await portal.loginPartner(db, emailA, password)).toEqual({ ok: false });

    const consumed = await invite.consumePortalInvite(db, issued.invite.token, password);
    expect(consumed).toEqual({ ok: true, partnerUserId: issued.invite.partnerUserId });
    expect((await portal.loginPartner(db, emailA, password)).ok).toBe(true);
  });

  it("burns the token — a second use of the same invite fails", async () => {
    const issued = await issue();
    if (!issued.ok) return;
    expect((await invite.consumePortalInvite(db, issued.invite.token, password)).ok).toBe(true);
    expect(await invite.consumePortalInvite(db, issued.invite.token, "another long password")).toEqual({
      ok: false,
      refusal: "invalid_token",
    });
    // ...and the first password still works, so the failed retry changed nothing.
    expect((await portal.loginPartner(db, emailA, password)).ok).toBe(true);
  });

  it("stores only the hash — the raw token never reaches the database", async () => {
    const issued = await issue();
    if (!issued.ok) return;
    const [row] = await db
      .select({ hash: schema.partnerUsers.inviteTokenHash })
      .from(schema.partnerUsers)
      .where(eq(schema.partnerUsers.id, issued.invite.partnerUserId));
    expect(row?.hash).toBeTruthy();
    expect(row?.hash).not.toBe(issued.invite.token);
  });

  it("refuses an expired invite", async () => {
    const issued = await issue();
    if (!issued.ok) return;
    await db
      .update(schema.partnerUsers)
      .set({ inviteExpiresAt: new Date(Date.now() - 1000) })
      .where(eq(schema.partnerUsers.id, issued.invite.partnerUserId));
    expect(await invite.consumePortalInvite(db, issued.invite.token, password)).toEqual({
      ok: false,
      refusal: "invalid_token",
    });
  });

  it("expires an invite in seven days, not longer", async () => {
    const issued = await issue();
    if (!issued.ok) return;
    const days = (issued.invite.expiresAt.getTime() - Date.now()) / 86_400_000;
    expect(days).toBeGreaterThan(6.9);
    expect(days).toBeLessThan(7.1);
  });

  it("re-inviting replaces the old token rather than leaving two live", async () => {
    const first = await issue();
    const second = await issue();
    if (!first.ok || !second.ok) return;
    expect(second.invite.partnerUserId).toBe(first.invite.partnerUserId); // same account
    expect(await invite.consumePortalInvite(db, first.invite.token, password)).toEqual({
      ok: false,
      refusal: "invalid_token",
    });
    expect((await invite.consumePortalInvite(db, second.invite.token, password)).ok).toBe(true);
  });

  it("refuses a short password without burning the token", async () => {
    const issued = await issue();
    if (!issued.ok) return;
    expect(await invite.consumePortalInvite(db, issued.invite.token, "short")).toEqual({
      ok: false,
      refusal: "password_too_short",
    });
    // The token survived a rejected attempt — a typo must not cost a re-invite.
    expect((await invite.consumePortalInvite(db, issued.invite.token, password)).ok).toBe(true);
  });

  it("refuses to invite a non-referral partner", async () => {
    const result = await invite.invitePartnerToPortal(db, {
      partnerId: ids.partnerDelivery,
      email: `${ids.partnerDelivery}@partner.test`,
      name: "Delivery Person",
      actorUserId: ids.staff,
      actorRole: "admin",
    });
    expect(result).toEqual({ ok: false, refusal: "not_a_referral_partner" });
  });

  it("refuses to invite into a partnership that is not active, since sign-in would let nobody in", async () => {
    const result = await invite.invitePartnerToPortal(db, {
      partnerId: ids.partnerPending,
      email: `${ids.partnerPending}@partner.test`,
      name: "Pending Person",
      actorUserId: ids.staff,
      actorRole: "admin",
    });
    expect(result).toEqual({ ok: false, refusal: "partner_not_active" });
  });

  it("refuses to move an address that already belongs to another partner", async () => {
    await issue();
    const stolen = await issue(emailA, ids.partnerB);
    expect(stolen).toEqual({ ok: false, refusal: "email_taken" });
    const [row] = await db
      .select({ partnerId: schema.partnerUsers.partnerId })
      .from(schema.partnerUsers)
      .where(eq(schema.partnerUsers.email, emailA));
    expect(row?.partnerId).toBe(ids.partnerA); // unmoved
  });

  it("normalises the address on the way in, whatever case it was typed", async () => {
    const issued = await issue(`  ${emailA.toUpperCase()}  `);
    if (!issued.ok) return;
    expect(issued.invite.email).toBe(emailA);
    // Same account, not a second one created under a different case.
    const rows = await db
      .select({ id: schema.partnerUsers.id })
      .from(schema.partnerUsers)
      .where(eq(schema.partnerUsers.partnerId, ids.partnerA));
    expect(rows.length).toBe(1);
  });

  it("signs every other device out when the password is set", async () => {
    const issued = await issue();
    if (!issued.ok) return;
    await invite.consumePortalInvite(db, issued.invite.token, password);
    const login = await portal.loginPartner(db, emailA, password);
    expect(login.ok).toBe(true);
    if (!login.ok) return;

    // A reset is how someone recovers an account another person holds; leaving
    // that person's session alive would defeat it.
    const reset = await invite.requestPortalPasswordReset(db, emailA);
    expect(reset).not.toBeNull();
    if (!reset) return;
    await invite.consumePortalInvite(db, reset.token, "a different long passphrase");
    expect(await portal.validatePartnerSession(db, login.token)).toBeNull();
    expect((await portal.loginPartner(db, emailA, "a different long passphrase")).ok).toBe(true);
  });

  it("attack: a reset link left in a mailbox dies when the password is changed", async () => {
    const issued = await issue();
    expect(issued.ok).toBe(true);
    if (!issued.ok) return;
    await invite.consumePortalInvite(db, issued.invite.token, password);

    // The partner asks for a reset, then signs in and changes their password
    // from the account page instead — the ordinary "I remembered it" path.
    const reset = await invite.requestPortalPasswordReset(db, emailA);
    expect(reset).not.toBeNull();
    if (!reset) return;
    const changed = await portal.changePartnerPassword(db, {
      partnerUserId: issued.invite.partnerUserId,
      currentPassword: password,
      newPassword: "a different long passphrase",
    });
    expect(changed.ok).toBe(true);

    // Anyone still holding that mail — a shared mailbox, a forwarded thread —
    // used to be able to set the password again and revoke the real partner's
    // sessions doing it. The link is dead now.
    expect(await invite.consumePortalInvite(db, reset.token, "attacker chosen passphrase")).toEqual({
      ok: false,
      refusal: "invalid_token",
    });
    expect((await portal.loginPartner(db, emailA, "a different long passphrase")).ok).toBe(true);
    expect((await portal.loginPartner(db, emailA, "attacker chosen passphrase")).ok).toBe(false);
  });

  it("attack: a reset link also dies when the partner just signs in with the old password", async () => {
    const issued = await issue();
    expect(issued.ok).toBe(true);
    if (!issued.ok) return;
    await invite.consumePortalInvite(db, issued.invite.token, password);

    const reset = await invite.requestPortalPasswordReset(db, emailA);
    expect(reset).not.toBeNull();
    if (!reset) return;
    // "I asked for a reset, then remembered it." Without this the mail sat live
    // for seven days for whoever reached that inbox next.
    expect((await portal.loginPartner(db, emailA, password)).ok).toBe(true);
    expect(await invite.consumePortalInvite(db, reset.token, "attacker chosen passphrase")).toEqual({
      ok: false,
      refusal: "invalid_token",
    });
  });

  it("answers a reset for an unknown address with nothing to render", async () => {
    expect(await invite.requestPortalPasswordReset(db, "stranger@nowhere.test")).toBeNull();
  });

  it("will not redeem an invite for a disabled account", async () => {
    const issued = await issue();
    if (!issued.ok) return;
    await db
      .update(schema.partnerUsers)
      .set({ disabledAt: new Date() })
      .where(eq(schema.partnerUsers.id, issued.invite.partnerUserId));
    expect(await invite.consumePortalInvite(db, issued.invite.token, password)).toEqual({
      ok: false,
      refusal: "invalid_token",
    });
    // A disabled account cannot start a reset either.
    expect(await invite.requestPortalPasswordReset(db, emailA)).toBeNull();

    await db
      .update(schema.partnerUsers)
      .set({ disabledAt: null })
      .where(eq(schema.partnerUsers.id, issued.invite.partnerUserId));
  });

  it("will not re-enable a disabled account by re-inviting it", async () => {
    // Disabling is a deliberate revocation. Pressing "Invite" must not quietly
    // undo it and post a working credential to an address we cut off on
    // purpose — otherwise the redemption guard above is trivially bypassed by
    // the button next to it.
    const first = await issue();
    if (!first.ok) return;
    await db
      .update(schema.partnerUsers)
      .set({ disabledAt: new Date() })
      .where(eq(schema.partnerUsers.id, first.invite.partnerUserId));

    expect(await issue()).toEqual({ ok: false, refusal: "account_disabled" });

    const [row] = await db
      .select({ disabledAt: schema.partnerUsers.disabledAt })
      .from(schema.partnerUsers)
      .where(eq(schema.partnerUsers.id, first.invite.partnerUserId));
    expect(row?.disabledAt).not.toBeNull(); // still revoked

    await db
      .update(schema.partnerUsers)
      .set({ disabledAt: null })
      .where(eq(schema.partnerUsers.id, first.invite.partnerUserId));
    // Once re-enabled explicitly, inviting works again.
    expect((await issue()).ok).toBe(true);
  });

  it("records the issue and the redemption in the audit trail", async () => {
    const issued = await issue();
    if (!issued.ok) return;
    await invite.consumePortalInvite(db, issued.invite.token, password);
    const rows = await db
      .select({ action: schema.auditEvents.action })
      .from(schema.auditEvents)
      .where(eq(schema.auditEvents.entityId, issued.invite.partnerUserId));
    expect(rows.map((r) => r.action)).toEqual(
      expect.arrayContaining(["portal.invite_issued", "portal.password_set"]),
    );
    // The token must never appear in the trail.
    const all = await db
      .select({ after: schema.auditEvents.after })
      .from(schema.auditEvents)
      .where(eq(schema.auditEvents.entityId, issued.invite.partnerUserId));
    expect(JSON.stringify(all)).not.toContain(issued.invite.token);
  });
});
