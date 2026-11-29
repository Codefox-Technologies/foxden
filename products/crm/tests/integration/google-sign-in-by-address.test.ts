import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { newId } from "@/common/ids";

// Before anything reads env(), which caches: a Workspace domain beside the
// gmail.com `foxden init` wrote for an owner@gmail.com admin, and that owner.
const RUN = newId("r");
const OWNER = `owner-${RUN}@gmail.com`;
process.env.ALLOWED_EMAIL_DOMAINS = "acme.test, gmail.com";
process.env.SEED_OWNER_EMAIL = OWNER;
// A real Google client, so Google's sign-in door is open (`signInDoors`).
process.env.GOOGLE_CLIENT_ID = "id.apps.googleusercontent.com";
process.env.GOOGLE_CLIENT_SECRET = "secret";

// Google, stubbed at its one network call: the token exchange hands back the
// id_token a case sets. The signed state, the claims, the admission rule, the
// provisioning and the session are the real ones.
const google = vi.hoisted(() => ({ idToken: "" }));
vi.mock("@/modules/integrations/google/oauth", async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  exchangeCode: async () => ({ access_token: "at", expires_in: 3600, id_token: google.idToken }),
}));
// Storing the Gmail grant after sign-in is best-effort, and beside the point.
vi.mock("@/modules/integrations/google/connection", async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  saveConnection: async () => {},
}));
// The session cookie lands here, so "signed in" is something a case can see.
const jar = vi.hoisted(() => new Map<string, string>());
vi.mock("next/headers", () => ({
  cookies: async () => ({
    get: (name: string) => (jar.has(name) ? { name, value: jar.get(name) } : undefined),
    set: (name: string, value: string) => void jar.set(name, value),
    delete: (name: string) => void jar.delete(name),
  }),
  headers: async () => new Headers(),
}));

/**
 * Google sign-in where the only listed domain beside the client's own is public
 * mail (FNC-95), through the real login callback.
 *
 * gmail.com on the list used to make every verified Gmail account in the world
 * a member, a colleague and internal mail. It is dropped now, and a verified
 * address on a domain the instance does not admit gets in only as somebody the
 * instance already knows: an account, an invitation, or the first owner while
 * nobody active is an admin.
 */
describe("Google sign-in by address when the listed domain is public mail", () => {
  let db: typeof import("@/db/client").db;
  let schema: typeof import("@/db/schema");
  let GET: typeof import("@/app/api/integrations/google/callback/route").GET;
  let signState: typeof import("@/modules/integrations/google/oauth").signState;

  const stranger = `stranger-${RUN}@gmail.com`;
  const early = `early-${RUN}@gmail.com`;
  const rep = `rep-${RUN}@acme.test`;
  const boss = `boss-${RUN}@acme.test`;
  const leaver = `leaver-${RUN}@contoso.test`;
  const agent = `agent-${RUN}@gmail.com`;
  const emails = [stranger, early, rep, boss, leaver, agent, OWNER];

  const admitted = { path: "/", error: null, signedIn: true };
  const refused = { path: "/login", error: "domain_not_allowed", signedIn: false };

  beforeAll(async () => {
    ({ db } = await import("@/db/client"));
    schema = await import("@/db/schema");
    ({ GET } = await import("@/app/api/integrations/google/callback/route"));
    ({ signState } = await import("@/modules/integrations/google/oauth"));
  });

  afterAll(async () => {
    const { inArray } = await import("drizzle-orm");
    await db.delete(schema.userInvites).where(inArray(schema.userInvites.email, emails));
    // Sessions go with their user.
    await db.delete(schema.users).where(inArray(schema.users.email, emails));
  });

  /** One trip through the callback, as Google's redirect makes it. */
  async function signIn(email: string, hd?: string) {
    const claims = { email, email_verified: true, name: "Someone", ...(hd ? { hd } : {}) };
    google.idToken = `e30.${Buffer.from(JSON.stringify(claims)).toString("base64url")}.sig`;
    jar.clear();
    // From the browser the start route sent: its nonce is in the cookie too.
    const state = signState("login", "nonce");
    const res = await GET(
      new NextRequest(`http://localhost/api/integrations/google/callback?state=${state}&code=c`, {
        headers: { cookie: "fennec_google_oauth=nonce" },
      }),
    );
    const to = new URL(res.headers.get("location")!);
    return { path: to.pathname, error: to.searchParams.get("error"), signedIn: jar.has("crm_session") };
  }

  async function account(email: string) {
    const { eq } = await import("drizzle-orm");
    return (await db.select().from(schema.users).where(eq(schema.users.email, email)))[0];
  }

  it("refuses a verified Gmail address nobody here knows, and makes no account", async () => {
    expect(await signIn(stranger)).toEqual(refused);
    expect(await account(stranger)).toBeUndefined();
  });

  it("admits the same address once it is invited, as the role it was invited as", async () => {
    const { inviteMember, listPendingInvites } = await import("@/modules/auth/members");
    await inviteMember(db, null, { email: stranger, role: "admin" });
    expect(await signIn(stranger)).toEqual(admitted);
    expect((await account(stranger))?.role).toBe("admin");
    // Spent, so it cannot let anybody in a second time.
    expect((await listPendingInvites(db)).filter((i) => i.email === stranger)).toEqual([]);
  });

  it("lets an existing account back in at its address, and not once it is switched off", async () => {
    // Made while gmail.com still admitted anyone: the instances this lands on.
    const id = newId("usr");
    await db.insert(schema.users).values({ id, email: early, name: "Early", role: "member" });
    expect(await signIn(early)).toEqual(admitted);
    expect((await account(early))?.id).toBe(id);

    const { eq } = await import("drizzle-orm");
    await db.update(schema.users).set({ disabledAt: new Date() }).where(eq(schema.users.id, id));
    expect(await signIn(early)).toEqual(refused);
  });

  it("never signs anybody in as the company's agent at a verified Gmail address", async () => {
    // Codefox Admin made the agent's row; an agent never signs in, and being an
    // account the instance knows is no way round that.
    const id = newId("usr");
    await db.insert(schema.users).values({ id, email: agent, name: "Agent", role: "member", kind: "agent" });
    expect(await signIn(agent)).toEqual(refused);
    expect(await account(agent)).toMatchObject({ id, role: "member", kind: "agent" });
  });

  it("lets nobody in by address on a domain Google does not answer for", async () => {
    // An account made through another sign-in (Entra, Codefox Admin) at a
    // domain this list does not hold. Its holder left, and still has a personal
    // Google account opened on the work address years ago: verified once, no
    // `hd`. The domain's refusal stands.
    const id = newId("usr");
    await db.insert(schema.users).values({ id, email: leaver, name: "Leaver", role: "admin" });
    expect(await signIn(leaver)).toEqual(refused);
    // The same address as a Workspace account is one Google answers for.
    expect(await signIn(leaver, "contoso.test")).toEqual(admitted);
    expect((await account(leaver))?.id).toBe(id);
  });

  it("counts a Gmail address as nobody's colleague, and its mail as not internal", async () => {
    // The list's other two readers: a Gmail signer was "one of us" to the
    // document-view and SOW logic, and a Gmail contact's mail was never synced.
    const { eq } = await import("drizzle-orm");
    const { isColleague } = await import("@/modules/capture/colleague");
    const { syncableContacts } = await import("@/modules/integrations/google/auto-sync");
    const client = `client-${RUN}@gmail.com`;
    const contactId = newId("cnt");
    await db.insert(schema.contacts).values({
      id: contactId,
      firstName: "Client",
      email: client,
      normalizedEmail: client,
      source: "outbound",
    });
    try {
      expect(await isColleague(db, client)).toBe(false);
      expect(await isColleague(db, `anyone-${RUN}@acme.test`)).toBe(true);
      expect((await syncableContacts()).get(client)).toBe(contactId);
    } finally {
      await db.delete(schema.contacts).where(eq(schema.contacts.id, contactId));
    }
  });

  it("still makes a Workspace account on a listed domain a member", async () => {
    // Production's path: codefox.ai is a Workspace domain, so nothing changes.
    expect(await signIn(rep, "acme.test")).toEqual(admitted);
    expect((await account(rep))?.role).toBe("member");
  });

  it("makes the owner on gmail.com the manager while nobody active is one, and nothing while somebody is", async () => {
    const { and, eq, inArray, isNull } = await import("drizzle-orm");
    await db.insert(schema.users).values({ id: newId("usr"), email: boss, name: "Boss", role: "admin" });
    // With an admin, the owner's address is an ordinary one nobody knows.
    expect(await signIn(OWNER)).toEqual(refused);
    expect(await account(OWNER)).toBeUndefined();

    // Every active admin stood down for the moment, as on a fresh install.
    const stoodDown = await db
      .update(schema.users)
      .set({ role: "member" })
      .where(and(eq(schema.users.role, "admin"), isNull(schema.users.disabledAt)))
      .returning({ id: schema.users.id });
    try {
      expect(await signIn(OWNER)).toEqual(admitted);
      expect((await account(OWNER))?.role).toBe("admin");
    } finally {
      await db
        .update(schema.users)
        .set({ role: "admin" })
        .where(inArray(schema.users.id, stoodDown.map((u) => u.id)));
    }
  });
});
