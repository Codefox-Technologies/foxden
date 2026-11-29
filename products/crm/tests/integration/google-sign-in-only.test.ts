import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { newId } from "@/common/ids";

// Before anything reads env(), which caches: a real Google client, a Workspace
// domain, a service account for the rollup, and sign-in only.
const RUN = newId("r");
process.env.GOOGLE_CLIENT_ID = "id.apps.googleusercontent.com";
process.env.GOOGLE_CLIENT_SECRET = "secret";
process.env.ALLOWED_EMAIL_DOMAINS = "acme.test";
process.env.GOOGLE_SA_KEY_BASE64 = "e30=";
process.env.GOOGLE_SIGNIN_ONLY = "true";

// Google, stubbed at its network calls. The token exchange hands back a refresh
// token, the thing a stored grant is made of, so "nothing stored" is the
// callback's choice rather than Google's. Every read of a mailbox or calendar
// is a spy that must never be called.
const google = vi.hoisted(() => ({ idToken: "" }));
vi.mock("@/modules/integrations/google/oauth", async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  exchangeCode: async () => ({ access_token: "at", refresh_token: "rt", expires_in: 3600, id_token: google.idToken }),
}));
const reads = vi.hoisted(() => ({
  token: vi.fn(async (_userId: string) => ({ accessToken: "tok", accountEmail: "rep@acme.test" })),
  mail: vi.fn(async () => ({ items: [], truncated: false })),
  calendar: vi.fn(async () => []),
  mailbox: vi.fn(async () => []),
}));
vi.mock("@/modules/integrations/google/connection", async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  // Only the user reaches the spy. The first argument is the database client,
  // and a failing assertion prints a spy's calls: the whole client, until the
  // run is killed for memory.
  getAccessToken: (_db: unknown, userId: string) => reads.token(userId),
}));
vi.mock("@/modules/integrations/google/google-api", async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  gmailSearchAll: reads.mail,
  calendarSearchEvents: reads.calendar,
  mailboxWindow: reads.mailbox,
}));
// The session cookie lands here, so the connect route sees who signed in.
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
 * GOOGLE_SIGNIN_ONLY=true (FNC-95): Google signs people in and nothing more.
 *
 * Before it, the only way to stop Fennec reading mail was GOOGLE_PROVIDER=off,
 * which took Google sign-in with it. Here the sign-in is the real callback, and
 * the readers are the real sync, backfill and rollup, run against a grant that
 * was stored before the switch — the case where a box keeps reading mail
 * unless every reader asks.
 */
describe("Google for sign-in only", () => {
  let db: typeof import("@/db/client").db;
  let schema: typeof import("@/db/schema");
  let eq: typeof import("drizzle-orm").eq;

  const rep = `rep-${RUN}@acme.test`;
  const companyId = newId("cmp");
  const contactId = newId("cnt");
  let userId = "";

  beforeAll(async () => {
    ({ db } = await import("@/db/client"));
    schema = await import("@/db/schema");
    ({ eq } = await import("drizzle-orm"));
  });

  afterAll(async () => {
    await db.delete(schema.contacts).where(eq(schema.contacts.id, contactId));
    await db.delete(schema.companies).where(eq(schema.companies.id, companyId));
    // Sessions and the connection go with their user.
    await db.delete(schema.users).where(eq(schema.users.email, rep));
  });

  it("signs a Workspace account in, and stores no Google grant for it", async () => {
    const { GET } = await import("@/app/api/integrations/google/callback/route");
    const { signState } = await import("@/modules/integrations/google/oauth");
    const claims = { email: rep, email_verified: true, hd: "acme.test", name: "Rep" };
    google.idToken = `e30.${Buffer.from(JSON.stringify(claims)).toString("base64url")}.sig`;
    const res = await GET(
      new NextRequest(`http://localhost/api/integrations/google/callback?state=${signState("login", "nonce")}&code=c`, {
        headers: { cookie: "fennec_google_oauth=nonce" },
      }),
    );

    expect(new URL(res.headers.get("location")!).pathname).toBe("/");
    expect(jar.has("crm_session")).toBe(true);
    const [user] = await db.select().from(schema.users).where(eq(schema.users.email, rep));
    userId = user!.id;
    expect(await db.select().from(schema.googleConnections).where(eq(schema.googleConnections.userId, userId))).toEqual([]);
  });

  it("refuses the Workspace connect for the signed-in person, naming the variable", async () => {
    // Continues from the test above: its session is in the jar.
    const { GET } = await import("@/app/api/integrations/google/connect/route");
    const res = await GET();
    expect(res.status).toBe(400);
    expect(((await res.json()) as { error: string }).error).toContain("GOOGLE_SIGNIN_ONLY=true");
  });

  it("reads no mailbox or calendar, even through a grant stored before the switch", async () => {
    await db
      .insert(schema.googleConnections)
      .values({ userId, accountEmail: rep, tokenCache: "{}" })
      .onConflictDoNothing();
    // A customer the rollup and the backfill would both look up.
    await db.insert(schema.companies).values({ id: companyId, name: `Buyer ${RUN}` });
    const email = `buyer-${RUN}@buyer.test`;
    await db.insert(schema.contacts).values({
      id: contactId,
      firstName: "Buyer",
      email,
      normalizedEmail: email,
      companyId,
      source: "outbound",
    });

    const { backfillContactHistory, runAutoSync } = await import("@/modules/integrations/google/auto-sync");
    const { runEngagementRecompute } = await import("@/modules/integrations/google/engagement-job");
    expect(await runAutoSync()).toEqual({ users: 0, emails: 0, events: 0, errors: [] });
    expect(await backfillContactHistory(contactId)).toEqual({ emails: 0 });
    expect(await runEngagementRecompute(db)).toBe(0);

    expect(reads.token).not.toHaveBeenCalled();
    expect(reads.mail).not.toHaveBeenCalled();
    expect(reads.calendar).not.toHaveBeenCalled();
    expect(reads.mailbox).not.toHaveBeenCalled();
  });
});
