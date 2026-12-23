import { randomBytes } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { newId } from "@/common/ids";

/**
 * A Microsoft sign-in is admitted by exactly the rules a Google one is, `sso_links` is keyed on `(provider,
 * subject)`, and one address is only ever one person. The Microsoft callback's own gates are unit tests beside
 * the route.
 */

const ALLOWED_DOMAIN = `allowed-${randomBytes(3).toString("hex")}.test`;
const tag = () => randomBytes(4).toString("hex");

describe("SSO sign-in resolution — Google and Microsoft, one set of rules", () => {
  let db: typeof import("@/db/client").db;
  let sql: typeof import("@/db/client").sql;
  let schema: typeof import("@/db/schema");
  let eq: typeof import("drizzle-orm").eq;
  let and: typeof import("drizzle-orm").and;
  let resolveSsoIdentity: typeof import("@/modules/signin/service").resolveSsoIdentity;

  const createdOrgIds: string[] = [];
  const createdIdentityIds: string[] = [];
  const createdInvitationIds: string[] = [];
  let homeOrgId: string;
  let clientOrgId: string;
  let savedAllowed: string | undefined;

  const entra = (subject: string, email: string) =>
    ({ provider: "entra", subject, email, name: "Entra Person", picture: null }) as const;
  const google = (subject: string, email: string) =>
    ({ provider: "google", subject, email, name: "Google Person", picture: null }) as const;

  async function identityWith(email: string, links: Array<{ provider: string; subject: string }> = []) {
    const id = newId("idn");
    createdIdentityIds.push(id);
    await db.insert(schema.identities).values({ id, email, name: "Existing", orgId: homeOrgId });
    for (const link of links) {
      await db.insert(schema.ssoLinks).values({ id: newId("sso"), identityId: id, ...link });
    }
    return id;
  }

  async function identitiesWithEmail(email: string) {
    return db.select().from(schema.identities).where(eq(schema.identities.email, email));
  }

  beforeAll(async () => {
    // Env parses once, on first use, so this is set before any import reaches it.
    savedAllowed = process.env.SIGNIN_ALLOWED_DOMAINS;
    process.env.SIGNIN_ALLOWED_DOMAINS = ALLOWED_DOMAIN;

    ({ db, sql } = await import("@/db/client"));
    schema = await import("@/db/schema");
    ({ eq, and } = await import("drizzle-orm"));
    ({ resolveSsoIdentity } = await import("@/modules/signin/service"));

    const existingHome = await db
      .select({ id: schema.orgs.id })
      .from(schema.orgs)
      .where(eq(schema.orgs.kind, "home"));
    if (existingHome[0]) {
      homeOrgId = existingHome[0].id;
    } else {
      homeOrgId = newId("org");
      createdOrgIds.push(homeOrgId);
      await db.insert(schema.orgs).values({ id: homeOrgId, name: "Codefox", kind: "home" });
    }

    clientOrgId = newId("org");
    createdOrgIds.push(clientOrgId);
    await db.insert(schema.orgs).values({ id: clientOrgId, name: "Client", kind: "client" });
  });

  afterAll(async () => {
    for (const id of createdInvitationIds) {
      await db.delete(schema.invitations).where(eq(schema.invitations.id, id));
    }
    for (const id of createdIdentityIds) {
      await db.delete(schema.identities).where(eq(schema.identities.id, id));
    }
    for (const id of createdOrgIds) {
      await db.delete(schema.orgs).where(eq(schema.orgs.id, id));
    }
    await sql.end();
    if (savedAllowed === undefined) delete process.env.SIGNIN_ALLOWED_DOMAINS;
    else process.env.SIGNIN_ALLOWED_DOMAINS = savedAllowed;
  });

  it("refuses an address the door does not admit, before anything is created", async () => {
    const email = `stranger-${tag()}@elsewhere.test`;
    const result = await resolveSsoIdentity(db, entra(`oid-${tag()}`, email));

    expect(result).toMatchObject({ ok: false, refusal: "domain_not_allowed" });
    expect(await identitiesWithEmail(email)).toHaveLength(0);
  });

  // What the setup link's window reads: only an admitted sign-in is one.
  it("records the provider as the way in when the person is admitted, and nothing when they are refused", async () => {
    const subject = `g-${tag()}`;
    const email = `carol-${tag()}@${ALLOWED_DOMAIN}`;
    const id = await identityWith(email, [{ provider: "google", subject }]);
    const method = async () => (await identitiesWithEmail(email))[0]?.lastLoginMethod;

    await db.update(schema.identities).set({ status: "suspended" }).where(eq(schema.identities.id, id));
    expect(await resolveSsoIdentity(db, google(subject, email))).toMatchObject({ ok: false, refusal: "identity_suspended" });
    expect(await method()).toBeNull();

    await db.update(schema.identities).set({ status: "active" }).where(eq(schema.identities.id, id));
    expect(await resolveSsoIdentity(db, google(subject, email))).toMatchObject({ ok: true });
    expect(await method()).toBe("google");
    const { someoneLastSignedInBy } = await import("@/modules/signin/sign-in-record");
    expect(await someoneLastSignedInBy(db, ["google"])).toBe(true);
  });

  it("refuses case 3: an unknown Entra subject whose address belongs to an already-linked identity", async () => {
    // A Microsoft account arrives with the address of a Google-linked person. Linking on the address would be
    // account takeover, and a second identity would be two people for one address, so neither happens.
    const email = `alice-${tag()}@${ALLOWED_DOMAIN}`;
    const googleSubject = `g-${tag()}`;
    const id = await identityWith(email, [{ provider: "google", subject: googleSubject }]);
    const oid = `oid-${tag()}`;

    const result = await resolveSsoIdentity(db, entra(oid, email.toUpperCase()));

    expect(result).toMatchObject({ ok: false, refusal: "email_belongs_to_another_account" });
    expect(await identitiesWithEmail(email)).toHaveLength(1);
    const entraLinks = await db
      .select()
      .from(schema.ssoLinks)
      .where(and(eq(schema.ssoLinks.provider, "entra"), eq(schema.ssoLinks.subject, oid)));
    expect(entraLinks).toHaveLength(0);

    const viaGoogle = await resolveSsoIdentity(db, google(googleSubject, email));
    expect(viaGoogle.ok && viaGoogle.identity.id).toBe(id);
  });

  it("admits an invited address from a client org, binding sso_links('entra', oid)", async () => {
    const email = `guest-${tag()}@client-domain.test`;
    const invitationId = newId("inv");
    createdInvitationIds.push(invitationId);
    await db.insert(schema.invitations).values({
      id: invitationId,
      email,
      orgId: clientOrgId,
      tokenHash: `test-${tag()}`,
      expiresAt: new Date(Date.now() + 60 * 60 * 1000),
    });
    const oid = `oid-${tag()}`;

    // The provider spelled the address with capitals and padding; the person is still the one the invitation
    // names.
    const result = await resolveSsoIdentity(db, entra(oid, `  ${email.toUpperCase()} `));

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    createdIdentityIds.push(result.identity.id);
    expect(result.identity.email).toBe(email);
    expect(result.identity.orgId).toBe(clientOrgId);

    const [link] = await db
      .select()
      .from(schema.ssoLinks)
      .where(and(eq(schema.ssoLinks.provider, "entra"), eq(schema.ssoLinks.subject, oid)));
    expect(link?.identityId).toBe(result.identity.id);

    const [invitation] = await db
      .select()
      .from(schema.invitations)
      .where(eq(schema.invitations.id, invitationId));
    expect(invitation?.acceptedIdentityId).toBe(result.identity.id);
  });

  it("leaves an invitation to an org suspended since it was sent unused, and creates nobody", async () => {
    const email = `guest-${tag()}@client-domain.test`;
    const suspendedOrg = newId("org");
    createdOrgIds.unshift(suspendedOrg);
    await db.insert(schema.orgs).values({ id: suspendedOrg, name: "Suspended since", kind: "client", status: "suspended" });
    const invitationId = newId("inv");
    createdInvitationIds.push(invitationId);
    await db.insert(schema.invitations).values({
      id: invitationId,
      email,
      orgId: suspendedOrg,
      tokenHash: `test-${tag()}`,
      expiresAt: new Date(Date.now() + 60 * 60 * 1000),
    });

    expect(await resolveSsoIdentity(db, entra(`oid-${tag()}`, email))).toMatchObject({
      ok: false,
      refusal: "org_not_active",
    });
    const [invitation] = await db.select().from(schema.invitations).where(eq(schema.invitations.id, invitationId));
    expect(invitation?.acceptedAt).toBeNull();
    expect(await identitiesWithEmail(email)).toHaveLength(0);
  });

  it("resolves an existing sso_links('entra', oid) even after the address changed", async () => {
    const oid = `oid-${tag()}`;
    const before = `renamed-${tag()}@${ALLOWED_DOMAIN}`;
    const id = await identityWith(before, [{ provider: "entra", subject: oid }]);
    const after = `renamed-${tag()}@${ALLOWED_DOMAIN}`;

    const result = await resolveSsoIdentity(db, entra(oid, after));

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    // The subject is the identity: same row, and the address follows it.
    expect(result.identity.id).toBe(id);
    expect(result.identity.email).toBe(after);
    expect(await identitiesWithEmail(before)).toHaveLength(0);
  });

  it("signs a known subject in when its new address belongs to someone else, keeping the address it had", async () => {
    // The provider renamed the account to an address another person here holds. Following it would break the
    // uniqueness of `identities.email` and lock the person out for good.
    const oid = `oid-${tag()}`;
    const own = `own-${tag()}@${ALLOWED_DOMAIN}`;
    const id = await identityWith(own, [{ provider: "entra", subject: oid }]);
    const taken = `taken-${tag()}@${ALLOWED_DOMAIN}`;
    const holder = await identityWith(taken);

    const result = await resolveSsoIdentity(db, entra(oid, taken));

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.identity.id).toBe(id);
    expect(result.identity.email).toBe(own);
    expect((await identitiesWithEmail(taken)).map((row) => row.id)).toEqual([holder]);
  });

  it("lets the first Microsoft sign-in claim an identity that has no provider link yet", async () => {
    // Nothing to take over, so the first verified sign-in with that address binds.
    const email = `imported-${tag()}@${ALLOWED_DOMAIN}`;
    const id = await identityWith(email);
    const oid = `oid-${tag()}`;

    const result = await resolveSsoIdentity(db, entra(oid, email));

    expect(result.ok && result.identity.id).toBe(id);
    const [link] = await db
      .select()
      .from(schema.ssoLinks)
      .where(and(eq(schema.ssoLinks.provider, "entra"), eq(schema.ssoLinks.subject, oid)));
    expect(link?.identityId).toBe(id);
  });

  it("still resolves a known Google subject exactly as before", async () => {
    const subject = `g-${tag()}`;
    const email = `bob-${tag()}@${ALLOWED_DOMAIN}`;
    const id = await identityWith(email, [{ provider: "google", subject }]);

    const result = await resolveSsoIdentity(db, google(subject, email));

    expect(result.ok && result.identity.id).toBe(id);
    expect(result.ok && result.org.id).toBe(homeOrgId);
  });
});
