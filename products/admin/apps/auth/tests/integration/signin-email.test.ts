import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { newId } from "@/common/ids";

// A real mailbox-token round trip, without granting access to the console.
describe("email sign-in for an Arctic member", () => {
  let db: typeof import("@/db/client").db;
  let sql: typeof import("@/db/client").sql;
  let schema: typeof import("@/db/schema");
  let email: typeof import("@/modules/signin/email");
  const orgId = newId("org");
  const identityId = newId("idn");
  const address = `member-${randomUUID()}@email-test.invalid`;

  beforeAll(async () => {
    ({ db, sql } = await import("@/db/client"));
    schema = await import("@/db/schema");
    email = await import("@/modules/signin/email");
    await db.insert(schema.orgs).values({ id: orgId, name: "Email test", kind: "client" });
    await db.insert(schema.identities).values({ id: identityId, email: address, orgId });
    const { grantApp } = await import("@/modules/grants/service");
    await grantApp(db, { identityId, app: "recall", role: "member", actorIdentityId: null });
  });

  afterAll(async () => {
    await db.delete(schema.emailLoginTokens).where(eq(schema.emailLoginTokens.email, address));
    await db.delete(schema.identities).where(eq(schema.identities.id, identityId));
    await db.delete(schema.orgs).where(eq(schema.orgs.id, orgId));
    await sql.end();
  });

  it("redeems once, resumes the product, and still refuses console access", async () => {
    const next = "/api/authorize?client_id=recall&state=test";
    let sent = "";
    expect(await email.issueSignInLink(db, address, {}, async (_to, url) => {
      sent = url;
      return { ok: true };
    }, "https://admin.example.test", next)).toEqual({ status: "sent" });
    const link = new URL(sent);
    expect(link.searchParams.get("next")).toBe(next);
    const result = await email.consumeSignInLink(db, link.searchParams.get("token")!, true);
    expect(result).toMatchObject({ ok: true, role: null, identity: { id: identityId } });
    expect(await email.consumeSignInLink(db, link.searchParams.get("token")!, true))
      .toMatchObject({ ok: false, refusal: "email_link_invalid" });
    expect(await email.signInWithEmail(db, address)).toMatchObject({ ok: false, refusal: "no_console_access" });
    const sessions = await import("@/modules/sessions/service");
    const token = await sessions.createSession(db, identityId);
    expect(await sessions.validateAuthSession(db, token)).toMatchObject({ identityId });
    expect(await sessions.validateSession(db, token)).toBeNull();
    const { assertIssuanceFloor } = await import("@/modules/oidc/issuance");
    expect(await assertIssuanceFloor(db, identityId, "recall")).toMatchObject({ ok: true });
    expect(await assertIssuanceFloor(db, identityId, "management")).toMatchObject({ ok: false });
    await db.update(schema.appGrants).set({ revokedAt: new Date() }).where(eq(schema.appGrants.identityId, identityId));
    expect(await assertIssuanceFloor(db, identityId, "recall")).toMatchObject({ ok: false });
  });

  // What the setup link's window reads (`identities.last_login_method`, 0051): a mailed link that was used proves
  // the mail sender works; the setup link runs `signInWithEmail` too, and must never read as that proof.
  it("records a mailed link that was used as the way in, and nothing for the sign-in the setup link shares", async () => {
    const record = await import("@/modules/signin/sign-in-record");
    const method = async () =>
      (await db.select({ method: schema.identities.lastLoginMethod }).from(schema.identities).where(eq(schema.identities.id, identityId)))[0]?.method;
    await db.update(schema.identities).set({ lastLoginMethod: null }).where(eq(schema.identities.id, identityId));

    // The path the setup link takes: the person is signed in, and no way in is recorded by it.
    expect(await email.signInWithEmail(db, address, true)).toMatchObject({ ok: true });
    expect(await method()).toBeNull();
    await record.noteSignedIn(db, identityId, "setup_link");
    expect(await method()).toBe("setup_link");
    expect(await record.someoneLastSignedInBy(db, [])).toBe(false);

    // A link that is refused records nothing; one that is redeemed records the mail sender.
    expect(await email.consumeSignInLink(db, "not-a-token", true)).toMatchObject({ ok: false });
    expect(await method()).toBe("setup_link");
    await db.delete(schema.emailLoginTokens).where(eq(schema.emailLoginTokens.email, address));
    let sent = "";
    await email.issueSignInLink(db, address, {}, async (_to, url) => {
      sent = url;
      return { ok: true };
    }, "https://admin.example.test");
    expect(await email.consumeSignInLink(db, new URL(sent).searchParams.get("token")!, true)).toMatchObject({ ok: true });
    expect(await method()).toBe("email");
    expect(await record.someoneLastSignedInBy(db, ["email"])).toBe(true);
  });

  it("gives an invitee who arrives by link the name the inviter typed", async () => {
    const invitee = `invitee-${randomUUID()}@email-test.invalid`;
    const { createInvitation } = await import("@/modules/invitations/service");
    await createInvitation(db, { email: invitee, name: "Carol Member", orgId, apps: [], actorIdentityId: null });
    let sent = "";
    await email.issueSignInLink(db, invitee, {}, async (_to, url) => {
      sent = url;
      return { ok: true };
    }, "https://admin.example.test", "/api/authorize?client_id=recall");
    const result = await email.consumeSignInLink(db, new URL(sent).searchParams.get("token")!, true);
    expect(result).toMatchObject({ identity: { email: invitee, name: "Carol Member" } });
    await db.delete(schema.emailLoginTokens).where(eq(schema.emailLoginTokens.email, invitee));
    await db.delete(schema.invitations).where(eq(schema.invitations.email, invitee));
    await db.delete(schema.identities).where(eq(schema.identities.email, invitee));
  });

  it("rejects suspended identities even on a product sign-in", async () => {
    await db.update(schema.identities).set({ status: "suspended" }).where(eq(schema.identities.id, identityId));
    expect(await email.signInWithEmail(db, address, true))
      .toMatchObject({ ok: false, refusal: "identity_suspended" });
  });
});
