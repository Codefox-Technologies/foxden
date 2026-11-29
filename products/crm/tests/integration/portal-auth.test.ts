import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { newId } from "@/common/ids";
import { hashPassword } from "@codefox/shared/auth/password.ts";

/**
 * The Partner Portal's safety argument, asserted (PRD P-1).
 *
 * Two claims carry the whole design and neither is checked at runtime by
 * anything else, so they are checked here:
 *
 *  1. The two identities are mutually unresolvable. A `partner_session` token
 *     presented as `crm_session` resolves to nobody, and the reverse also
 *     fails — not because a condition somewhere was written correctly, but
 *     because the tables and the key domains are different.
 *  2. The three gates are applied on every resolution, so revoking any one of
 *     them takes effect on the next request with no separate revocation step.
 */
describe("partner portal auth integration", () => {
  let db: typeof import("@/db/client").db;
  let sql: typeof import("@/db/client").sql;
  let schema: typeof import("@/db/schema");
  let portal: typeof import("@/modules/portal/auth");
  let staffAuth: typeof import("@/modules/auth/service");
  let eq: typeof import("drizzle-orm").eq;
  let inArray: typeof import("drizzle-orm").inArray;

  const password = "correct horse battery staple";
  // One fixture per gate, so a failure names which gate broke.
  const ids = {
    brand: newId("br"),
    staffUser: newId("usr"),
    // active + referral: the only combination that may sign in
    contactOk: newId("ct"),
    partnerOk: newId("prt"),
    userOk: newId("pu"),
    // active + referral, but the person is disabled
    contactDisabled: newId("ct"),
    partnerDisabled: newId("prt"),
    userDisabled: newId("pu"),
    // referral, but the partnership is pending (no signed agreement)
    contactPending: newId("ct"),
    partnerPending: newId("prt"),
    userPending: newId("pu"),
    // referral, but the partnership has ended
    contactEnded: newId("ct"),
    partnerEnded: newId("prt"),
    userEnded: newId("pu"),
    // active, but a delivery partner — would sign in to an empty room
    contactDelivery: newId("ct"),
    partnerDelivery: newId("prt"),
    userDelivery: newId("pu"),
    // active + referral, invited and never accepted: no password yet
    contactInvited: newId("ct"),
    partnerInvited: newId("prt"),
    userInvited: newId("pu"),
    // active + referral with a password, for the response-time test's wrong
    // passwords, so they are not counted against userOk's sign-in alert
    contactTimed: newId("ct"),
    partnerTimed: newId("prt"),
    userTimed: newId("pu"),
  };

  beforeAll(async () => {
    ({ db, sql } = await import("@/db/client"));
    schema = await import("@/db/schema");
    portal = await import("@/modules/portal/auth");
    staffAuth = await import("@/modules/auth/service");
    ({ eq, inArray } = await import("drizzle-orm"));

    const hash = await hashPassword(password);
    await db.insert(schema.brands).values({ id: ids.brand, name: "Portal Test", slug: ids.brand });
    await db.insert(schema.users).values({
      id: ids.staffUser,
      email: `${ids.staffUser}@test.local`,
      name: "Staff User",
      role: "member",
    });

    const cases = [
      { c: ids.contactOk, p: ids.partnerOk, u: ids.userOk, status: "active", kind: "referral", disabled: null },
      { c: ids.contactDisabled, p: ids.partnerDisabled, u: ids.userDisabled, status: "active", kind: "referral", disabled: new Date() },
      { c: ids.contactPending, p: ids.partnerPending, u: ids.userPending, status: "pending", kind: "referral", disabled: null },
      { c: ids.contactEnded, p: ids.partnerEnded, u: ids.userEnded, status: "ended", kind: "referral", disabled: null },
      { c: ids.contactDelivery, p: ids.partnerDelivery, u: ids.userDelivery, status: "active", kind: "delivery", disabled: null },
      { c: ids.contactInvited, p: ids.partnerInvited, u: ids.userInvited, status: "active", kind: "referral", disabled: null },
      { c: ids.contactTimed, p: ids.partnerTimed, u: ids.userTimed, status: "active", kind: "referral", disabled: null },
    ] as const;

    await db.insert(schema.contacts).values(
      cases.map((k) => ({ id: k.c, firstName: "Partner", lastName: k.p })),
    );
    await db.insert(schema.partners).values(
      cases.map((k) => ({
        id: k.p,
        contactId: k.c,
        brandId: ids.brand,
        name: `Partner ${k.p}`,
        status: k.status,
        kind: k.kind,
      })),
    );
    await db.insert(schema.partnerUsers).values(
      cases.map((k) => ({
        id: k.u,
        partnerId: k.p,
        email: `${k.u}@partner.test`,
        name: "Portal Person",
        passwordHash: k.u === ids.userInvited ? null : hash,
        disabledAt: k.disabled,
      })),
    );
  });

  afterAll(async () => {
    const partnerIds = [
      ids.partnerOk,
      ids.partnerDisabled,
      ids.partnerPending,
      ids.partnerEnded,
      ids.partnerDelivery,
      ids.partnerInvited,
      ids.partnerTimed,
    ];
    // The file's sign-in rows go with its accounts. Left behind, the failed
    // sign-ins count toward a burst alert in the next file on this database, and
    // an alert this file raised would spend portal-signin-burst.test.ts's push budget.
    const userIds = [
      ids.userOk,
      ids.userDisabled,
      ids.userPending,
      ids.userEnded,
      ids.userDelivery,
      ids.userInvited,
      ids.userTimed,
    ];
    await db.delete(schema.auditEvents).where(inArray(schema.auditEvents.entityId, userIds));
    // partner_users RESTRICTs its partner, so accounts go first.
    await db.delete(schema.partnerUsers).where(inArray(schema.partnerUsers.partnerId, partnerIds));
    await db.delete(schema.partners).where(inArray(schema.partners.id, partnerIds));
    await db.delete(schema.contacts).where(
      inArray(schema.contacts.id, [
        ids.contactOk,
        ids.contactDisabled,
        ids.contactPending,
        ids.contactEnded,
        ids.contactDelivery,
        ids.contactInvited,
        ids.contactTimed,
      ]),
    );
    await db.delete(schema.users).where(eq(schema.users.id, ids.staffUser));
    await db.delete(schema.brands).where(eq(schema.brands.id, ids.brand));
    await sql.end({ timeout: 5 });
  });

  it("signs a live referral partner in and resolves their session", async () => {
    const result = await portal.loginPartner(db, `${ids.userOk}@partner.test`, password);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.session).toMatchObject({ partnerUserId: ids.userOk, partnerId: ids.partnerOk });

    const resolved = await portal.validatePartnerSession(db, result.token);
    expect(resolved).toMatchObject({ partnerUserId: ids.userOk, partnerId: ids.partnerOk });
  });

  it("refuses a partner token presented as a staff session, and the reverse", async () => {
    const partnerLogin = await portal.loginPartner(db, `${ids.userOk}@partner.test`, password);
    expect(partnerLogin.ok).toBe(true);
    if (!partnerLogin.ok) return;
    const staffToken = await staffAuth.createSession(db, ids.staffUser);

    // A partner token is not a staff identity...
    expect(await staffAuth.validateSession(db, partnerLogin.token)).toBeNull();
    // ...and a staff token is not a partner identity.
    expect(await portal.validatePartnerSession(db, staffToken)).toBeNull();

    // Each still works in its own house — proving the nulls above are the
    // separation biting, not two broken lookups.
    expect(await staffAuth.validateSession(db, staffToken)).toMatchObject({ id: ids.staffUser });
    expect(await portal.validatePartnerSession(db, partnerLogin.token)).toMatchObject({
      partnerUserId: ids.userOk,
    });
  });

  it("cannot resolve a partner session stored under the staff key domain", async () => {
    // The same raw token, hashed under "session" instead of "partner-session",
    // must not resolve — the key domains are what make the tokens unswappable.
    const { generateToken, hashToken } = await import("@/common/crypto");
    const raw = generateToken();
    await db.insert(schema.partnerSessions).values({
      id: newId("pses"),
      partnerUserId: ids.userOk,
      tokenHash: hashToken(raw, "session"),
      expiresAt: new Date(Date.now() + 60_000),
    });
    expect(await portal.validatePartnerSession(db, raw)).toBeNull();
  });

  it("refuses sign-in for a disabled person, a pending, an ended and a non-referral partner", async () => {
    for (const user of [ids.userDisabled, ids.userPending, ids.userEnded, ids.userDelivery]) {
      const result = await portal.loginPartner(db, `${user}@partner.test`, password);
      expect(result, `expected ${user} to be refused`).toEqual({ ok: false });
    }
  });

  it("kills a live session the moment its partner stops being active", async () => {
    const login = await portal.loginPartner(db, `${ids.userOk}@partner.test`, password);
    expect(login.ok).toBe(true);
    if (!login.ok) return;
    expect(await portal.validatePartnerSession(db, login.token)).not.toBeNull();

    // Ending the relationship is the ONLY action taken — no revocation step.
    await db
      .update(schema.partners)
      .set({ status: "ended" })
      .where(eq(schema.partners.id, ids.partnerOk));
    expect(await portal.validatePartnerSession(db, login.token)).toBeNull();

    await db
      .update(schema.partners)
      .set({ status: "active" })
      .where(eq(schema.partners.id, ids.partnerOk));
    expect(await portal.validatePartnerSession(db, login.token)).not.toBeNull();
  });

  it("kills a live session the moment the person is disabled", async () => {
    const login = await portal.loginPartner(db, `${ids.userOk}@partner.test`, password);
    expect(login.ok).toBe(true);
    if (!login.ok) return;

    await db
      .update(schema.partnerUsers)
      .set({ disabledAt: new Date() })
      .where(eq(schema.partnerUsers.id, ids.userOk));
    expect(await portal.validatePartnerSession(db, login.token)).toBeNull();

    await db
      .update(schema.partnerUsers)
      .set({ disabledAt: null })
      .where(eq(schema.partnerUsers.id, ids.userOk));
  });

  it("refuses a wrong password, an unknown address and an empty token identically", async () => {
    expect(await portal.loginPartner(db, `${ids.userOk}@partner.test`, "wrong")).toEqual({
      ok: false,
    });
    expect(await portal.loginPartner(db, "nobody@nowhere.test", password)).toEqual({ ok: false });
    expect(await portal.validatePartnerSession(db, "")).toBeNull();
    expect(await portal.validatePartnerSession(db, "not-a-token")).toBeNull();
  });

  it("matches the address case-insensitively", async () => {
    const result = await portal.loginPartner(db, `${ids.userOk}@PARTNER.test`.toUpperCase(), password);
    expect(result.ok).toBe(true);
  });

  it("refuses an account that has no password yet (invited, never accepted)", async () => {
    await db
      .update(schema.partnerUsers)
      .set({ passwordHash: null })
      .where(eq(schema.partnerUsers.id, ids.userOk));
    try {
      expect(await portal.loginPartner(db, `${ids.userOk}@partner.test`, password)).toEqual({
        ok: false,
      });
      // An empty password must not satisfy a null hash either.
      expect(await portal.loginPartner(db, `${ids.userOk}@partner.test`, "")).toEqual({ ok: false });
    } finally {
      // Put back even when an assertion fails, or every later sign-in as
      // userOk fails with it.
      const hash = await hashPassword(password);
      await db
        .update(schema.partnerUsers)
        .set({ passwordHash: hash })
        .where(eq(schema.partnerUsers.id, ids.userOk));
    }
  });

  it("does not leak invited-but-not-yet-activated accounts by response time", async () => {
    // `verifyPassword` short-circuits on a null hash, so without a deliberate
    // dummy verify an invited account answers in ~1ms while a wrong password
    // pays for argon2: an enumeration oracle over exactly the accounts an
    // attacker most wants to find. Measured against a wrong password on a live
    // account rather than a fixed threshold, so the assertion holds on any
    // machine. (It was measured against a disabled account, which the sign-in
    // never finds, so that side lost its hash along with the invited one and
    // the comparison could not see the leak.) The median of five sign-ins a
    // side, so one stall on a busy machine is not read as a leak. Five failures
    // each stays under the eight that raise a sign-in alert.
    const time = async (fn: () => Promise<unknown>) => {
      const started = process.hrtime.bigint();
      await fn();
      return Number(process.hrtime.bigint() - started) / 1e6;
    };
    const median = (samples: number[]) => samples.sort((a, b) => a - b)[2]!;
    // Warm argon2 so its first-call setup is not billed to the first sample.
    await portal.loginPartner(db, "warmup@nowhere.test", password);

    const invited: number[] = [];
    const wrongPassword: number[] = [];
    for (let i = 0; i < 5; i++) {
      invited.push(await time(() => portal.loginPartner(db, `${ids.userInvited}@partner.test`, password)));
      wrongPassword.push(await time(() => portal.loginPartner(db, `${ids.userTimed}@partner.test`, "wrong")));
    }

    // The invited path must not be the near-instant outlier a null hash would
    // otherwise make it. Within half: honest medians land near 1:1, and the
    // leak this guards measured about 5x apart on a fast machine and 8x on the
    // CI box, so a quarter (the bound earlier) caught one such run by
    // only 0.02 ms.
    expect(median(invited)).toBeGreaterThan(median(wrongPassword) / 2);
  });

  it("finds an account whose address was stored with mixed case", async () => {
    // Uniqueness is enforced on lower(email); a lookup keyed on the raw column
    // would miss a row the index considers the same account.
    await db
      .update(schema.partnerUsers)
      .set({ email: `${ids.userOk}@Partner.Test` })
      .where(eq(schema.partnerUsers.id, ids.userOk));
    const result = await portal.loginPartner(db, `${ids.userOk}@partner.test`, password);
    expect(result.ok).toBe(true);

    await db
      .update(schema.partnerUsers)
      .set({ email: `${ids.userOk}@partner.test` })
      .where(eq(schema.partnerUsers.id, ids.userOk));
  });

  it("refuses an expired session", async () => {
    const login = await portal.loginPartner(db, `${ids.userOk}@partner.test`, password);
    expect(login.ok).toBe(true);
    if (!login.ok) return;
    const { hashToken } = await import("@/common/crypto");
    await db
      .update(schema.partnerSessions)
      .set({ expiresAt: new Date(Date.now() - 1000) })
      .where(eq(schema.partnerSessions.tokenHash, hashToken(login.token, "partner-session")));
    expect(await portal.validatePartnerSession(db, login.token)).toBeNull();
  });

  it("stores no raw token, and logout and revoke-all really end sessions", async () => {
    const login = await portal.loginPartner(db, `${ids.userOk}@partner.test`, password);
    expect(login.ok).toBe(true);
    if (!login.ok) return;

    const stored = await db
      .select({ tokenHash: schema.partnerSessions.tokenHash })
      .from(schema.partnerSessions)
      .where(eq(schema.partnerSessions.partnerUserId, ids.userOk));
    for (const row of stored) expect(row.tokenHash).not.toBe(login.token);

    await portal.partnerLogout(db, login.token);
    expect(await portal.validatePartnerSession(db, login.token)).toBeNull();

    const a = await portal.loginPartner(db, `${ids.userOk}@partner.test`, password);
    const b = await portal.loginPartner(db, `${ids.userOk}@partner.test`, password);
    expect(a.ok && b.ok).toBe(true);
    if (!a.ok || !b.ok) return;
    await portal.revokePartnerSessions(db, ids.userOk);
    expect(await portal.validatePartnerSession(db, a.token)).toBeNull();
    expect(await portal.validatePartnerSession(db, b.token)).toBeNull();
  });

  it("changes a password, rotates this session and kills every other one", async () => {
    const email = `${ids.userOk}@partner.test`;
    const here = await portal.loginPartner(db, email, password);
    const elsewhere = await portal.loginPartner(db, email, password);
    expect(here.ok && elsewhere.ok).toBe(true);
    if (!here.ok || !elsewhere.ok) return;

    const next = "an-even-longer-password";
    const result = await portal.changePartnerPassword(db, {
      partnerUserId: ids.userOk,
      currentPassword: password,
      newPassword: next,
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;

    // EVERY prior token is dead, including the one that made the change: a
    // partner changing their password because that token leaked must not be
    // left holding the leaked token. A replacement comes back instead.
    expect(await portal.validatePartnerSession(db, here.token)).toBeNull();
    expect(await portal.validatePartnerSession(db, elsewhere.token)).toBeNull();
    expect(await portal.validatePartnerSession(db, result.token)).not.toBeNull();
    // The old password is dead, the new one works.
    expect(await portal.loginPartner(db, email, password)).toEqual({ ok: false });
    expect((await portal.loginPartner(db, email, next)).ok).toBe(true);

    // Put it back so the rest of the suite still knows the password.
    await portal.changePartnerPassword(db, {
      partnerUserId: ids.userOk,
      currentPassword: next,
      newPassword: password,
    });
  });

  it("refuses a password change without the current password, or a short one", async () => {
    expect(
      await portal.changePartnerPassword(db, {
        partnerUserId: ids.userOk,
        currentPassword: "not-the-password",
        newPassword: "a-perfectly-long-password",
      }),
    ).toEqual({ ok: false, refusal: "wrong_password" });

    expect(
      await portal.changePartnerPassword(db, {
        partnerUserId: ids.userOk,
        currentPassword: password,
        newPassword: "short",
      }),
    ).toEqual({ ok: false, refusal: "password_too_short" });

    // Neither refusal touched the credential.
    expect((await portal.loginPartner(db, `${ids.userOk}@partner.test`, password)).ok).toBe(true);
  });

  it("records the sign-in and the failure against the partner account", async () => {
    const before = await db
      .select({ id: schema.auditEvents.id })
      .from(schema.auditEvents)
      .where(eq(schema.auditEvents.actorPartnerUserId, ids.userOk));
    await portal.loginPartner(db, `${ids.userOk}@partner.test`, password);
    await portal.loginPartner(db, `${ids.userOk}@partner.test`, "wrong");
    const after = await db
      .select({ action: schema.auditEvents.action })
      .from(schema.auditEvents)
      .where(eq(schema.auditEvents.actorPartnerUserId, ids.userOk));
    expect(after.length).toBe(before.length + 2);
    expect(after.map((r) => r.action)).toEqual(
      expect.arrayContaining(["portal.signin", "portal.signin_failed"]),
    );
  });
});
