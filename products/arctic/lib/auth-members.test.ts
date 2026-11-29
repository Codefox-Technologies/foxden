import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { NextAuthConfig } from "next-auth";

vi.mock("server-only", () => ({}));

/**
 * Invite-only admission at the Google and OIDC door, through `auth.ts`'s own
 * `signIn` callback against a real Postgres.
 *
 * Foxden Cloud can draw a customer's own Google door beside Codefox.
 * Under `ARCTIC_ADMISSION=members` that door must admit exactly what the
 * Codefox one does: members, live invitations and ADMIN_EMAILS. Two things
 * stood in the way and are pinned here: the domain allowlist ran first (and
 * refused a teammate invited from another domain), and `RECALL_AUTH_IMPL=shared`
 * never called the admission check at all.
 */

const authState = vi.hoisted(() => ({ config: undefined as NextAuthConfig | undefined }));
vi.mock("next-auth", () => ({
  default: (config: NextAuthConfig) => {
    authState.config = config;
    return {
      handlers: { GET: async () => new Response(), POST: async () => new Response() },
      auth: async () => null,
      signIn: async () => undefined,
      signOut: async () => undefined,
    };
  },
}));

const KEYS = ["ARCTIC_ADMISSION", "ALLOWED_EMAIL_DOMAINS", "ADMIN_EMAILS", "RECALL_AUTH_IMPL", "AUTH_GOOGLE_ID", "AUTH_SECRET"] as const;
const saved = Object.fromEntries(KEYS.map((k) => [k, process.env[k]]));

const { createTestDatabase } = await import("../tests/pg");
const testDb = await createTestDatabase();
const { applySchema, getDb } = await import("./db");
await applySchema();

const ORG = "org_acme_test";

async function loadSignIn(env: Partial<Record<(typeof KEYS)[number], string>>) {
  vi.resetModules();
  for (const key of KEYS) {
    const value = env[key];
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  authState.config = undefined;
  await import("../auth");
  const config = authState.config as NextAuthConfig | undefined;
  const fn = config?.callbacks?.signIn as unknown as ((p: unknown) => Promise<boolean | string>) | undefined;
  if (!fn) throw new Error("auth.ts built no signIn callback");
  return (email: string, over: Record<string, unknown> = {}) =>
    fn({
      profile: { email, name: "Someone", email_verified: true, picture: null, sub: `sub-${email}`, ...over },
      account: { provider: "google", providerAccountId: `sub-${email}` },
    });
}

const MEMBERS = {
  ARCTIC_ADMISSION: "members",
  ALLOWED_EMAIL_DOMAINS: "acme.test",
  ADMIN_EMAILS: "owner@acme.test",
  AUTH_GOOGLE_ID: "client.apps.googleusercontent.com",
  AUTH_SECRET: "auth-members-test-secret",
};

beforeEach(async () => {
  const db = getDb()!;
  await db`delete from users`;
  await db`delete from user_invites`;
  await db`delete from organizations`;
  await db`insert into organizations (id, domain, name) values (${ORG}, 'acme.test', 'Acme')`;
  await db`insert into user_invites (id, org_id, email, role, token_hash, expires_at)
    values ('inv_c', ${ORG}, 'contractor@gmail.test', 'member', 'x', now() + interval '1 day')`;
});

afterAll(async () => {
  for (const [key, value] of Object.entries(saved)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  await testDb.drop();
});

describe("Google sign-in under ARCTIC_ADMISSION=members", () => {
  it("admits a teammate invited from outside the allowed domains, into the inviting org", async () => {
    const signIn = await loadSignIn(MEMBERS);
    expect(await signIn("contractor@gmail.test")).toBe(true);
    const [row] = await getDb()!<{ org_id: string }[]>`select org_id from users where email = 'contractor@gmail.test'`;
    expect(row.org_id).toBe(ORG);
  });

  it("refuses an uninvited address even on an allowed domain", async () => {
    const signIn = await loadSignIn(MEMBERS);
    expect(await signIn("stranger@acme.test")).toBe(false);
    expect(await getDb()!`select id from users where email = 'stranger@acme.test'`).toHaveLength(0);
  });

  it("still refuses an address the provider has not verified", async () => {
    const signIn = await loadSignIn(MEMBERS);
    expect(await signIn("contractor@gmail.test", { email_verified: false })).toBe(false);
  });

  it("ignores RECALL_AUTH_IMPL=shared, whose sign-in would skip the invitation check", async () => {
    const signIn = await loadSignIn({ ...MEMBERS, RECALL_AUTH_IMPL: "shared" });
    expect(await signIn("stranger@acme.test")).toBe(false);
    expect(await signIn("contractor@gmail.test")).toBe(true);
  });
});

describe("Google sign-in with admission open", () => {
  it("keeps the domain allowlist exactly as before", async () => {
    const signIn = await loadSignIn({ ...MEMBERS, ARCTIC_ADMISSION: undefined });
    expect(await signIn("contractor@gmail.test")).toBe(false);
    expect(await signIn("stranger@acme.test")).toBe(true);
  });
});
